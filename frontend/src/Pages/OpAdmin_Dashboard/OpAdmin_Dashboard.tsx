import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import SpeedexLogo from '../../assets/SpeedexLogo.jpg';
import {
    ClipboardList,
    CheckCircle2,
    AlertCircle,
    Package,
    LayoutDashboard,
    Truck,
    BarChart3,
    UserCircle2,
    Plus,
    Pencil,
    X,
    Hash,
    Eye,
    EyeOff,
    Lightbulb,
    Shield,
    Phone,
    Lock,
    ChevronRight,
    ChevronLeft,
    LogOut,
    Save,
    Loader2,
    User,
    Users,
    Trash2,
    Mail,
    RotateCcw,
    ThumbsUp,
    ThumbsDown,
    Download,
    FileText,
    Calendar,
    Filter,
    Repeat,
    ToggleLeft,
    Copy,
    Activity,
    Building,
    Clock,
    Play,
    Bell,
    Info,
    DollarSign,
    Flame,
    ArrowLeft,
    TrendingUp,
    UserCheck,
    Search,
    Check,
    ExternalLink,
    RefreshCw,
    Maximize2,
    Minimize2,
    Zap,
    Sliders,
} from 'lucide-react';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, PieChart, Pie, Cell, Legend } from 'recharts';
import './OpAdmin_Dashboard.css';
import { useNavigate, useSearchParams } from 'react-router-dom';
import TaskView, { TaskViewTask, formatDriverDisplay } from '../../components/TaskView/TaskView';
import { formatDriverDisplay as formatDriverDisplayShared } from '../../utils/driverUtils';
import { useToast } from '../../components/Toast/Toast';
import AuthenticatorSetupCard from '../../components/AuthenticatorSetupCard/AuthenticatorSetupCard';
import TrustedDevicesCard from '../../components/TrustedDevicesCard/TrustedDevicesCard';
import { resolveIncrementalTitlePreview } from '../../services/taskTitleUtils';
import {
    useAiTextSuggestion,
    AiTextSuggestButton,
    AiTextSuggestPreview,
} from '../../components/AiTextSuggestControl/AiTextSuggestControl';
import { formatDeadlineWithRemaining, formatDateOnly, parseLocalDate } from '../../utils/dateUtils';

import { usePreventBackNav } from '../../components/Auth/usePreventBackNav';
import GlobalHeader, { NotificationItem } from '../../components/GlobalHeader/GlobalHeader';
import Sidebar from '../../components/Sidebar/Sidebar';
import StatusCard from '../../components/StatusCard/StatusCard';
import DataTable, { ActionsDropdown } from '../../components/ui/DataTable';
import FormModal from '../../components/FormModal/FormModal';
import ActionButton from '../../components/ActionButton/ActionButton';
import ConfirmationModal from '../../components/ConfirmationModal/ConfirmationModal';
import StatusBadge from '../../components/ui/StatusBadge';
import { formatStatus, getStatusBadgeClass } from '../../utils/statusUtils';
import EmptyState from '../../components/ui/EmptyState';
import Pagination from '../../components/ui/Pagination';
import SubTabNav from '../../components/ui/SubTabNav';
import SearchableSelect from '../../components/ui/SearchableSelect';
import DateRangePicker from '../../components/ui/DateRangePicker';
import TaskManager, { TMTask } from '../../components/TaskManager/TaskManager';
import TaskSummaryTab from '../SystemAdmin_Dashboard/TaskSummaryTab';
import api from '../../api';
import { performLogout, getTabAuthItem, setTabAuthItem } from '../../components/Auth/authRedirect';
import axios from 'axios';
import AIAssignmentView from '../EmergingTechAI/AIAssignmentView';
import AnnouncementsTab from '../../components/AnnouncementsTab/AnnouncementsTab';
import AnnouncementBanner from '../../components/AnnouncementsTab/AnnouncementBanner';
import TaskTemplatesTab from './TaskTemplates/TaskTemplatesTab';
import { KpiDrillDownView } from './KpiDrillDown';
import OrgStructureTab from '../SystemAdmin_Dashboard/OrgStructureTab/OrgStructureTab';
import { EvaluationTemplateTab, PerformanceReviewTab } from './PerformanceEvaluation';
import DmsDeliveryTab from '../../components/DmsDeliveryTab/DmsDeliveryTab';
import PreDeliveryTab, { DmsPendingOrder } from '../../components/PreDeliveryTab/PreDeliveryTab';
import NotificationsTab from '../../components/NotificationsTab/NotificationsTab';
import SessionsTab from '../../components/SessionsTab/SessionsTab';
import { FomsFinancialMetricsView, FomsEndorsementItem } from '../../components/FomsFinancialMetrics';
import { aiService, SuitabilityResponseDTO } from '../../services/aiService';
import { suitabilityCache, reRankSuitabilityItems } from '../../services/suitabilityCache';
import { recordCreatedDmsOrder, syncDmsTaskCompleted } from '../../utils/dmsSyncUtils';
import type { TaskCreationIntegrationContext } from '../../types/taskCreationIntegration';

const NOTIF_TYPE_MAP: Record<number, string> = {
    0: 'TaskAssigned', 1: 'TaskUpdated', 2: 'TaskOverdue', 3: 'DeadlineWarning',
    4: 'PushBack', 5: 'TaskCancelled', 6: 'TaskResumed', 7: 'TaskOnHold',
    8: 'TaskCompleted', 9: 'TemplateTaskUnassigned'
};

interface ConfirmModalState {
    isOpen: boolean;
    variant: 'neutral' | 'danger' | 'warning' | 'info' | 'success';
    title: string;
    description: string;
    notice?: string;
    confirmLabel?: string;
    cancelLabel?: string;
    onConfirm: () => void;
}

const CONFIRM_CLOSED: ConfirmModalState = {
    isOpen: false,
    variant: 'neutral',
    title: '',
    description: '',
    onConfirm: () => { },
};

// --- Dashboard API Types ------------------------------------------------------

interface DashboardEmployeeWorkload {
    employeeId: string;
    employeeName: string;
    employeeNumber: string;
    role: string;
    department: string;
    activeTaskCount: number;
    overdueTaskCount: number;
    availabilityStatus: { status: string; isAvailable: boolean };
}

interface DepartmentWorkloadItem {
    departmentId: string;
    departmentName: string;
    totalActiveTasks: number;
    totalOverdueTasks: number;
    employeeCount: number;
}

interface TeamWorkloadItem {
    teamId: string;
    teamName: string;
    memberCount: number;
    totalActiveTasks: number;
    totalOverdueTasks: number;
}

interface DashboardResponse {
    totalActiveTasks: number;
    overdueTaskCount: number;
    notStartedCount: number;
    inProgressCount: number;
    donePendingReviewCount: number;
    onHoldCount: number;
    completedTodayCount: number;
    employeeWorkload: DashboardEmployeeWorkload[];
    departmentWorkload: DepartmentWorkloadItem[];
    teamWorkload: TeamWorkloadItem[];
}

interface EmployeeFilterOption {
    employeeId: string;
    employeeName: string;
}

interface DepartmentFilterOption {
    departmentId: string;
    departmentName: string;
}

interface ApiResponse<T> {
    isSuccess: boolean;
    message: string;
    data: T | null;
}

// --- Types --------------------------------------------------------------------

export type Priority = 'Urgent' | 'High' | 'Medium' | 'Low';  // match backend casing

export const normalizeCoordinatorPriority = (val: any): Priority => {
    if (val !== undefined && val !== null && val !== '') {
        if (typeof val === 'number') {
            const labels: Record<number, Priority> = { 0: 'Low', 1: 'Medium', 2: 'High', 3: 'Urgent' };
            if (val in labels) return labels[val];
        }
        if (typeof val === 'string' && val.trim()) {
            const s = val.trim().toLowerCase();
            if (s === 'low') return 'Low';
            if (s === 'medium') return 'Medium';
            if (s === 'high') return 'High';
            if (s === 'urgent') return 'Urgent';
        }
    }
    return 'Medium';
};
type TaskStatus = 'Draft' | 'Assigned' | 'Pending' | 'In Progress' | 'Pending Admin Review' | 'Done' | 'Completed' | 'Overdue';
type NavTab =
    | 'dashboard'
    | 'tasks'
    | 'team'
    | 'org_structure'
    | 'delivery'
    | 'pre_delivery'
    | 'finance'
    | 'reports'
    | 'profile'
    | 'reopen'
    | 'templates'
    | 'approvals'
    | 'activity_logs'
    | 'announcements'
    | 'notifications'
    | 'sessions'
    | 'notification_settings'
    | 'evaluation_templates'
    | 'performance_reviews'
    | 'kpi_configuration'
    | 'settings';

export interface TeamMember {
    accountId: string;
    employeeName: string;
    employeeNumber?: string;
    role: string;
    presenceStatus?: string;
    departmentId?: string;
    department?: string;
}

interface Task {
    taskId: string;
    taskTitle: string;
    taskDescription: string;
    taskCategory?: string;
    taskNumber?: string;
    taskReferenceNumber?: string;
    priority: Priority;
    classification: number;
    dueAt: string | null;
    taskStatus: TaskStatus;
    taskRemarks?: string;
    assignedEmployee: string;
    createdById?: string;
    createdByEmployee: string;
    assignedTo: string;
    /** Each assignee plus the completion percentage the employee reported. */
    assignees?: { fullName: string; completionPercentage: number }[];
    createdAt: string;
    updatedAt?: string;
    deleted?: boolean;
    Deleted?: boolean;
    supportingEvidenceUrl?: string;
    isConfidential?: boolean;
    isSLALocked?: boolean;
    attachmentCount?: number;
}

// DTOs matching backend
interface CreateTaskDTO {
    title: string;
    description: string;
    priorityLevel: number;
    classification: number;
    assignmentScope: number;
    deadline: string | null;
    assignedUserIds?: string[];
    assignedDepartmentId?: string;
    teamId?: string;
    isConfidential?: boolean;
}

interface UpdateTaskDTO {
    title?: string;
    description?: string;
    priorityLevel?: number;
    classification?: number;
    assignmentScope?: number;
    deadline?: string | null;
    assignedUserIds?: string[];
    assignedDepartmentId?: string;
    teamId?: string;
    isConfidential?: boolean;
}

// DTO from backend for duplicate warnings
interface DuplicateWarningDTO {
    taskId: string;
    title: string;
    status: string;
    similarityPercentage: number;
}

// Enriched match detail (fetched per-task from /api/Task/{id})
interface DuplicateDetailDTO extends DuplicateWarningDTO {
    referenceNumber?: string;
    description?: string;
    deadline?: string | null;
    priority?: string;
    assignee?: string;
    loading: boolean;
    error?: boolean;
}

// --- Reopen Request Types ------------------------------------------------------

interface ReopenRequest {
    requestId: string;
    referenceNumber?: string;
    taskId: string;
    taskTitle: string;
    employeeName: string;
    employeeId: string;
    reason: string;
    supportingEvidence?: string;
    currentStatus: TaskStatus;
    status: 'Pending' | 'Approved' | 'Rejected';
    submittedAt: string;
    reviewedAt?: string;
    adminRemarks?: string;
}

// --- Report Types --------------------------------------------------------------

interface ReportFilter {
    dateRangeStart: string;
    dateRangeEnd: string;
    employeeId: string;
    taskPriorityLevel: string;
    taskStatus: string;
    taskCategory: string;
}

interface TaskCompletionReport {
    totalTasksAssigned: number;
    totalTasksCompleted: number;
    totalTasksInProgress: number;
    totalTasksPendingReview: number;
    totalOverdueTasks: number;
    taskCompletionRate: number;
    overallOnTimeRate: number;
    averageTaskCompletionTimeHours: number;
    employeePerformanceSummary: EmployeePerformance[];
    tasks: TaskCompletionItem[];
}

interface TaskCompletionItem {
    taskId: string;
    taskReferenceNumber: string;
    title: string;
    assignedEmployee: string;
    department: string;
    priority: string;
    classification: string;
    createdAt: string;
    deadline: string;
    revisedDeadline?: string;
    completedAt?: string;
    durationHours: number;
    isOnTime: boolean;
    overdueHours: number;
    status: string;
}

interface EmployeePerformance {
    employeeName: string;
    totalAssigned: number;
    totalCompleted: number;
    completionRate: number;
    averageCompletionTimeHours: number;
}

interface OperationalFilter {
    dateRangeStart: string;
    dateRangeEnd: string;
    departmentId: string;
    employeeId: string;
    reportFormat: string;
}

interface OperationalSummaryReport {
    totalTasks: number;
    completedTasks: number;
    pendingTasks: number;
    overdueTasks: number;
    taskCompletionRate: number;
    overallOnTimeRate: number;
    overallSlaBreachRate: number;
    departmentSummaries: DepartmentOperationalSummary[];
    employeePerformanceSummary: OperationalEmployeePerformance[];
    workloadByCategory: WorkloadItem[];
    workloadByDepartment: WorkloadItem[];
    workloadByPriority: WorkloadItem[];
}

interface DepartmentOperationalSummary {
    departmentId?: string;
    departmentName: string;
    totalTasks: number;
    completedTasks: number;
    activeTasks: number;
    slaBreachedTasks: number;
    atRiskTasks: number;
    onTimeRate: number;
    slaBreachRate: number;
    tasksPerMember: number;
    workloadBalanceStatus: string; // Balanced, Moderate, Overloaded
}

interface FinancialInvoiceItem {
    invoiceNumber: string;
    fomsReference: string;
    clientAccount: string;
    department: string;
    billingDate: string;
    dueDate: string;
    paymentDate?: string;
    currency: string;
    amountBilled: number;
    amountPaid: number;
    outstandingBalance: number;
    paymentStatus: string;
    paymentMethod: string;
    fiscalPeriod: string;
}

interface FinancialReport {
    totalBilled: number;
    totalCollected: number;
    totalOutstanding: number;
    collectionRate: number;
    totalInvoices: number;
    overdueInvoicesCount: number;
    fiscalPeriod: string;
    dateRangeStart: string;
    dateRangeEnd: string;
    invoices: FinancialInvoiceItem[];
}

interface OperationalEmployeePerformance {
    employeeName: string;
    assigned: number;
    completed: number;
    overdue: number;
    completionRate: number;
}

interface WorkloadItem {
    categoryName: string;
    taskCount: number;
    percentage: number;
}

interface ReportFilterOption {
    id: string;
    name: string;
}

const TASK_CATEGORIES = [
    'RoutineDailyTask',
    'SpecialTask',
];

const TASK_STATUSES_FILTER = [
    'Pending',
    'In Progress',
    'Pending Admin Review',
    'Done',
    'Completed',
    'Overdue',
];

const PER_PAGE = 10;

const PRIORITY_LEVELS = ['Urgent', 'High', 'Medium', 'Low'];



// --- Task Template Types -------------------------------------------------------

interface TaskTemplateDTO {
    templateId: string;
    templateName: string;
    defaultTitle: string;
    templateDescription: string;
    priorityLevel: string;
    recurrenceType: string;
    recurrenceStartDate: string;
    assignedEmployeeId: string | null;
    assignedEmployeeName: string | null;
    templateStatus: string;
    nextGenerationDate: string | null;
    lastGeneratedDate: string | null;
    createdBy: string;
    createdByName: string | null;
    createdAt: string;
}

interface CreateTemplateDTO {
    templateName: string;
    defaultTitle: string;
    templateDescription: string;
    priorityLevel: string;
    recurrenceType: string;
    recurrenceStartDate: string;
    assignedEmployee: string | null;
    templateStatus: string;
}

const RECURRENCE_TYPES = ['Daily', 'Weekly', 'Monthly'];
const TEMPLATE_STATUSES = ['Active', 'Inactive'];
const RECURRENCE_LABELS: Record<string, string> = { Daily: 'Every day', Weekly: 'Every week', Monthly: 'Every month' };

// --- Mock Template Data (toggle to test without backend) ----------------------






const NAV_GROUPS = [
    {
        label: 'MAIN MENU',
        items: [
            { tab: 'dashboard' as NavTab, icon: LayoutDashboard, label: 'Dashboard' },
            { tab: 'tasks' as NavTab, icon: Package, label: 'Tasks' },
            { tab: 'team' as NavTab, icon: Users, label: 'Team' },
        ],
    },
    {
        label: 'TEMPLATES',
        items: [
            { tab: 'templates' as NavTab, icon: Copy, label: 'Task Templates' },
        ],
    },
    {
        label: 'REPORTS',
        items: [
            { tab: 'reports' as NavTab, icon: BarChart3, label: 'Reports' },
        ],
    },
    {
        label: 'ACCOUNT',
        items: [
            { tab: 'profile' as NavTab, icon: UserCircle2, label: 'Profile' },
            { tab: 'activity_logs' as NavTab, icon: Activity, label: 'Activity Logs' },
        ],
    },
];

// --- Helpers ------------------------------------------------------------------
const isEffectivelyOverdue = (t: Task): boolean =>
    t.taskStatus !== 'Completed' && t.taskStatus !== 'Draft' && t.taskStatus !== 'Done' && t.taskStatus !== 'Pending Admin Review' && t.taskStatus !== 'On Hold' && t.taskStatus !== 'Cancelled' && !!t.dueAt && new Date(t.dueAt) < new Date();

const getInitials = (name: string): string => {
    if (!name) return 'OA';
    const parts = name.trim().split(/\s+/);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return name.slice(0, 2).toUpperCase();
};

const statusBadgeClass = (s: string): string => getStatusBadgeClass(s);

// --- FSM (Finite State Machine) Task Status Transitions ----------------------
const FSM_TRANSITIONS: Record<string, string[]> = {
    'Draft': ['Assigned'],
    'Assigned': ['In Progress'],
    'In Progress': ['Pending Admin Review'],
    'Pending Admin Review': ['Completed', 'In Progress'],
    'Done': ['Completed'],
    'Completed': [],
    'Pending': [],
    'Overdue': [],
};

const isTransitionValid = (from: string, to: string): boolean =>
    FSM_TRANSITIONS[from]?.includes(to) ?? false;

const priorityDotClass = (p: Priority): string =>
    ({ Urgent: 'prio-dot urgent', High: 'prio-dot high', Medium: 'prio-dot medium', Low: 'prio-dot low' }[p]);

const fmtDate = (d: string): string => {
    if (!d) return '—';
    return new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
};

const fmtDateTime = (d: string): string => {
    if (!d) return '—';
    return new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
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

const getActivityDescription = (log: any, teamMembers?: TeamMember[]): string => {
    let desc = (log.description || log.Description || log.activityDescription || log.details || log.message || '').trim();
    if (desc) {
        const actor = log.actorName || log.userName || (log.firstName ? [log.firstName, log.lastName].filter(Boolean).join(' ') : '');
        desc = desc.replace(/Notification sent to user ([0-9a-fA-F-]{36}):/gi, (_match: string, guid: string) => {
            const member = teamMembers?.find(m => m.accountId?.toLowerCase() === guid.toLowerCase());
            const resolved = member?.employeeName || actor || 'user';
            return `Notification sent to ${resolved}:`;
        });
        desc = desc.replace(/Notification (\w+) marked as read by user ([0-9a-fA-F-]{36})/gi, (_match: string, nId: string, guid: string) => {
            const member = teamMembers?.find(m => m.accountId?.toLowerCase() === guid.toLowerCase());
            const resolved = member?.employeeName || actor || 'user';
            return `Notification ${nId} marked as read by ${resolved}`;
        });
        desc = desc.replace(/All notifications marked as read by user ([0-9a-fA-F-]{36})/gi, (_match: string, guid: string) => {
            const member = teamMembers?.find(m => m.accountId?.toLowerCase() === guid.toLowerCase());
            const resolved = member?.employeeName || actor || 'user';
            return `All notifications marked as read by ${resolved}`;
        });
        return desc;
    }
    const actor = log.actorName || log.userName || (log.firstName ? [log.firstName, log.lastName].filter(Boolean).join(' ') : 'User');
    const actionKey = String(log.actionType || log.activityType || '');
    const action = formatActionType(actionKey);
    const entity = log.targetEntity || 'record';
    const idSnippet = log.targetEntityId ? ` (#${String(log.targetEntityId).slice(0, 8)})` : '';

    switch (actionKey) {
        case 'Create':
            return `${actor} created new ${entity.toLowerCase()}${idSnippet}`;
        case 'Update':
            return `${actor} updated ${entity.toLowerCase()}${idSnippet}`;
        case 'Delete':
            return `${actor} deleted ${entity.toLowerCase()}${idSnippet}`;
        case 'StatusChange':
            return `${actor} changed ${entity.toLowerCase()} status${log.newValue ? ` to "${log.newValue}"` : ''}`;
        case 'Login':
            return `${actor} logged into the system`;
        case 'Logout':
            return `${actor} logged out`;
        case 'Upload':
            return `${actor} uploaded attachment for ${entity.toLowerCase()}${idSnippet}`;
        case 'Export':
            return `${actor} exported ${entity.toLowerCase()} report data`;
        case 'AccessDenied':
            return `Unauthorized access attempt to ${entity}`;
        case 'BlockedAction':
            return `Blocked action attempt on ${entity}`;
        case 'DuplicateOverride':
            return `${actor} confirmed duplicate task override`;
        default:
            return `${actor} performed ${action} on ${entity}${idSnippet}`;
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

const statusToProgress = (s: string): number => ({
    'Draft': 0,
    'Assigned': 10,
    'In Progress': 45,
    'Pending Admin Review': 75,
    'Done': 90,
    'Completed': 100,
    'Overdue': 45,
}[s] ?? 0);

// --- Sub-components -----------------------------------------------------------

const PRIO_META: Record<string, { label: string; color: string; bg: string; border: string; icon: string }> = {
    Urgent: { label: 'Urgent', color: '#7c1d1d', bg: '#fef2f2', border: '#fecaca', icon: '🔴' },
    High: { label: 'High', color: '#b91c1c', bg: '#fff7ed', border: '#fed7aa', icon: '🟠' },
    Medium: { label: 'Medium', color: '#92400e', bg: '#fffbeb', border: '#fde68a', icon: '🟡' },
    Low: { label: 'Low', color: '#065f46', bg: '#f0fdf4', border: '#bbf7d0', icon: '🟢' },
};

const PrioBadge: React.FC<{ p: Priority }> = ({ p }) => {
    const m = PRIO_META[p] ?? PRIO_META.Medium;
    return (
        <span style={{
            fontSize: '0.65rem', padding: '1px 8px', borderRadius: 999, fontWeight: 700,
            color: m.color, background: m.bg, border: `1px solid ${m.border}`,
            display: 'inline-flex', alignItems: 'center', gap: 3, whiteSpace: 'nowrap',
        }}>
            {m.icon} {m.label}
        </span>
    );
};

const ProgressBar: React.FC<{ pct: number; cls: string }> = ({ pct, cls }) => (
    <div className="progress-bar">
        <div className={`progress-fill ${cls}`} style={{ width: `${pct}%` }} />
    </div>
);

interface TaskRowProps {
    task: Task;
    onView: (id: string) => void;   // string not number
    onEdit?: (id: string) => void;
    showEditBtn?: boolean;
}

const TaskRow: React.FC<TaskRowProps> = ({ task, onView, onEdit, showEditBtn = false }) => {
    const od = isEffectivelyOverdue(task);
    const effectiveStatus = od ? 'Overdue' : task.taskStatus;
    const refDisplay = task.taskNumber || task.taskReferenceNumber || task.taskId.slice(0, 8).toUpperCase();

    return (
        <div className="task-item" onClick={() => onView(task.taskId)}>
            <div className="task-row-top">
                <span className={priorityDotClass(task.priority)} />
                <span className="task-name">
                    <span style={{ fontSize: 10, color: '#94a3b8', fontWeight: 600, letterSpacing: '0.05em', marginRight: 6 }}>
                        #{refDisplay}
                    </span>
                    {task.taskTitle}
                </span>
                <StatusBadge status={effectiveStatus} />
                {showEditBtn && onEdit && (
                    <ActionsDropdown
                        actions={[
                            {
                                label: 'Edit',
                                icon: <Pencil size={12} />,
                                onClick: () => onEdit(task.taskId)
                            },
                            {
                                label: 'View Details',
                                icon: <Eye size={12} />,
                                onClick: () => onView(task.taskId)
                            }
                        ]}
                    />
                )}
            </div>
            <div className="task-row-bottom">
                <span className="task-assignee">{task.assignedEmployee || 'Unassigned'}</span>
                {task.isConfidential && <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--status-failed)', background: 'rgba(238,93,80,0.08)', padding: '1px 6px', borderRadius: 4, marginRight: 8 }}>CONFIDENTIAL</span>}
                <span style={{ fontSize: 11, color: '#94a3b8', marginRight: 12 }}>{task.updatedAt ? fmtDateTime(task.updatedAt) : ''}</span>
                <span className={`task-due${od ? ' overdue' : ''}`}>{task.dueAt ? formatDeadlineWithRemaining(task.dueAt, { isEffectivelyOverdue: od, isCompleted: task.taskStatus === 'Completed' || task.taskStatus === 'Done' }) : '—'}</span>
            </div>
        </div>
    );
};

// --- Modal: New / Edit Task ---------------------------------------------------

interface TaskModalWorkloadInfo {
    accountId: string;
    employeeName: string;
    employeeNumber?: string;
    workload: number;
    department?: string;
    departmentId?: string;
    teamId?: string;
    teamName?: string;
    availabilityStatus: string;
    isAvailable: boolean;
}

export interface TaskModalProps {
    mode: 'new' | 'edit';
    initial?: Partial<Task>;
    teamMembers: TeamMember[];
    tasks: Task[];
    onSave: (data: CreateTaskDTO | UpdateTaskDTO) => Promise<void> | void;
    onClose: () => void;
    onDelete?: () => void;
    showSuccess?: (msg: string) => void;
    onFileChange?: (files: File[]) => void;
    hideOverlay?: boolean;
    isSaving?: boolean;
}

const formatDateForInput = (d: Date): string => {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export const getAdjustedSlaDeadline = (priority: Priority | string, baseDate = new Date()): Date => {
    const now = baseDate.getTime();
    switch (priority) {
        case 'Urgent':
            return new Date(now + 24 * 60 * 60 * 1000); // 24h SLA
        case 'High':
            return new Date(now + 48 * 60 * 60 * 1000); // 48h SLA (1-2 days)
        case 'Medium':
            return new Date(now + 72 * 60 * 60 * 1000); // 72h SLA (within 1 week)
        case 'Low':
            return new Date(now + 7 * 24 * 60 * 60 * 1000); // 7 days (any future)
        default:
            return new Date(now + 48 * 60 * 60 * 1000);
    }
};

const getPriorityDeadlineRange = (priority: Priority | ''): { min: string; max?: string; maxDate?: Date; helperText: string } => {
    const now = new Date();
    const minStr = formatDateForInput(now);

    if (priority === 'Urgent') {
        const d = new Date(now.getTime() + 24 * 60 * 60 * 1000);
        return {
            min: minStr,
            max: formatDateForInput(d),
            maxDate: d,
            helperText: '🔴 Urgent SLA: Locked to 24 hours from creation.',
        };
    }
    if (priority === 'High') {
        const d = new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000);
        return {
            min: minStr,
            max: formatDateForInput(d),
            maxDate: d,
            helperText: '🟠 High: Deadline must be 1 to 2 days only from current date.',
        };
    }
    if (priority === 'Medium') {
        const d = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
        return {
            min: minStr,
            max: formatDateForInput(d),
            maxDate: d,
            helperText: '🟡 Medium: Deadline must be within 1 week (7 days) from current date.',
        };
    }
    if (priority === 'Low') {
        return {
            min: minStr,
            max: undefined,
            maxDate: undefined,
            helperText: '🟢 Low: Any future date can be selected.',
        };
    }
    return {
        min: minStr,
        max: undefined,
        maxDate: undefined,
        helperText: 'Select a priority to see the allowed deadline range.',
    };
};

const getQuickPickOptions = (priority: Priority | '') => {
    if (priority === 'High') {
        return [
            { label: '+1 Day (24h)', hours: 24 },
            { label: '+2 Days (48h max)', hours: 48 },
        ];
    }
    if (priority === 'Medium') {
        return [
            { label: '+2 Days', hours: 48 },
            { label: '+3 Days', hours: 72 },
            { label: '+5 Days', hours: 120 },
            { label: '+1 Week (7d max)', hours: 168 },
        ];
    }
    if (priority === 'Low') {
        return [
            { label: '+1 Week', hours: 168 },
            { label: '+2 Weeks', hours: 336 },
            { label: '+1 Month (30d)', hours: 720 },
        ];
    }
    return [];
};

export const TaskModal: React.FC<TaskModalProps> = ({
    mode,
    initial = {},
    teamMembers,
    tasks = [],
    onSave,
    onClose,
    onDelete,
    showSuccess,
    onFileChange,
    hideOverlay = false,
    isSaving = false,
}) => {
    const existingTitles = useMemo(() => (tasks ?? []).map(t => t.taskTitle).filter(Boolean), [tasks]);
    const [submitting, setSubmitting] = useState(false);
    const isBusy = submitting || isSaving;
    const [formError, setFormError] = useState('');
    const [supportingEvidenceFiles, setSupportingEvidenceFiles] = useState<File[]>([]);
    const [isSinglePage, setIsSinglePage] = useState(false);
    const fileInputRef = useRef<HTMLInputElement>(null);

    const isPreDelivery = useMemo(() => Boolean(
        (initial as any)?.deliveryDetails?.dmsWaybillNo ||
        (initial as any)?.deliveryDetails?.dmsOrderId ||
        (initial.taskTitle && initial.taskTitle.toLowerCase().includes('pre-delivery'))
    ), [initial]);

    const isHistoricalDeadline = useMemo(() => {
        if ((initial as any)?.isHistoricalDeadline) return true;
        if ((initial as any)?.deliveryDetails?.isHistoricalDeadline) return true;
        if (isPreDelivery && initial.dueAt) {
            const d = new Date(initial.dueAt);
            return !isNaN(d.getTime()) && d.getTime() <= Date.now();
        }
        return false;
    }, [initial, isPreDelivery]);

    const originalExpectedDelivery = (initial as any)?.originalExpectedDelivery || (initial as any)?.deliveryDetails?.originalExpectedDelivery || '';

    // DMS pre-set deadline is only locked if the DMS order provided a valid FUTURE due date
    const hasDmsDeadline = Boolean(initial.dueAt && initial.dueAt.trim());
    const isDmsDeadlineLocked = isPreDelivery && hasDmsDeadline && !isHistoricalDeadline;

    const initialPriority = normalizeCoordinatorPriority(initial.priority ?? (initial as any).priorityLevel);

    const initialDueAt = useMemo(() => {
        if (!initial.dueAt) return '';
        const d = new Date(initial.dueAt);
        if (isNaN(d.getTime())) return '';
        if (isPreDelivery && d.getTime() <= Date.now()) {
            const adjusted = getAdjustedSlaDeadline(initialPriority);
            return formatDateForInput(adjusted);
        }
        return initial.dueAt.slice(0, 16);
    }, [initial.dueAt, initialPriority, isPreDelivery]);

    const [form, setForm] = useState({
        taskTitle: initial.taskTitle ?? '',
        taskDescription: initial.taskDescription ?? '',
        taskCategory: initial.taskCategory ?? '',
        priority: initialPriority,
        dueAt: initialDueAt,
        isConfidential: initial.isConfidential ?? false,
        assignmentScope: (initial.assignees && initial.assignees.length > 1 ? 'Team' : 'SingleEmployee') as 'SingleEmployee' | 'Team' | 'Department',
        assignedTo: initial.assignedTo ?? '',
        assignedDepartmentId: '',
        taskRemarks: initial.taskRemarks ?? '',
    });

    const [enableDelivery, setEnableDelivery] = useState(!!(initial as any)?.deliveryDetails);

    const opPriorityNum = form.priority === 'Low' ? 0 : form.priority === 'Medium' ? 1 : form.priority === 'High' ? 2 : form.priority === 'Urgent' ? 3 : undefined;
    const aiDescSuggest = useAiTextSuggestion({
        mode: 'description',
        sourceText: form.taskTitle,
        priority: opPriorityNum,
        isDelivery: enableDelivery,
    });
    const aiTitleSuggest = useAiTextSuggestion({
        mode: 'title',
        sourceText: form.taskDescription,
        priority: opPriorityNum,
        isDelivery: enableDelivery,
    });
    const [deliveryForm, setDeliveryForm] = useState({
        recipientName: (initial as any)?.deliveryDetails?.recipientName ?? '',
        recipientContact: (initial as any)?.deliveryDetails?.recipientContact ?? '',
        deliveryAddress: (initial as any)?.deliveryDetails?.deliveryAddress ?? '',
        area: (initial as any)?.deliveryDetails?.area ?? '',
        packageDescription: (initial as any)?.deliveryDetails?.packageDescription ?? (initial.taskTitle ?? ''),
        senderAddress: (initial as any)?.deliveryDetails?.senderAddress ?? 'STARS Operations Office',
        specialInstructions: (initial as any)?.deliveryDetails?.specialInstructions ?? '',
        courierEmployeeId: /^unassigned$/i.test(((initial as any)?.deliveryDetails?.courierEmployeeId ?? '').trim()) ? '' : ((initial as any)?.deliveryDetails?.courierEmployeeId ?? ''),
        courierFullName: /^unassigned$/i.test(((initial as any)?.deliveryDetails?.courierFullName ?? (initial as any)?.driverName ?? '').trim()) ? '' : ((initial as any)?.deliveryDetails?.courierFullName ?? (initial as any)?.driverName ?? ''),
        dmsOrderId: (initial as any)?.deliveryDetails?.dmsOrderId ?? undefined,
        dmsWaybillNo: (initial as any)?.deliveryDetails?.dmsWaybillNo ?? '',
        dmsStatus: (initial as any)?.deliveryDetails?.dmsStatus ?? '',
        taskType: (initial as any)?.deliveryDetails?.taskType ?? '',
        packageType: (initial as any)?.deliveryDetails?.packageType ?? '',
        weight: (initial as any)?.deliveryDetails?.weight ?? '',
        itemCount: (initial as any)?.deliveryDetails?.itemCount ?? undefined,
    });

    const [errors, setErrors] = useState<Record<string, string>>({});
    const [eligibleEmployees, setEligibleEmployees] = useState<TaskModalWorkloadInfo[]>([]);
    const [teamsForTask, setTeamsForTask] = useState<Array<{ id: string; name: string; memberCount: number; departmentId?: string; departmentName?: string; memberIds?: string[] }>>([]);
    const [departments, setDepartments] = useState<Array<{ id: string; name: string }>>([]);
    const [recommendation, setRecommendation] = useState<{ accountId: string; employeeName: string; reason: string; employeeNumber?: string; rank?: number } | null>(null);
    const [suitabilityRanks, setSuitabilityRanks] = useState<Record<string, { rank?: number; rationale?: string; score: number }>>({});
    const [selectedTeamId, setSelectedTeamId] = useState('');
    const [singleSearch, setSingleSearch] = useState('');
    const [filterDeptId, setFilterDeptId] = useState('');
    const [filterTeamId, setFilterTeamId] = useState('');
    const [isEvaluatingSuitability, setIsEvaluatingSuitability] = useState(false);

    const handleEvaluateSuitability = useCallback(async () => {
        if (isEvaluatingSuitability) return;

        const taskId = (initial as any)?.taskId || (initial as any)?.id;
        const deptId = filterDeptId || form.assignedDepartmentId;
        const classification = form.classification ?? (initial as any)?.classification ?? 0;

        const cacheKey = suitabilityCache.generateKey({
            taskId: taskId || undefined,
            departmentId: deptId || undefined,
            classification,
        });

        // Anti-spam cache check: reuse cached results without refetching
        const cached = suitabilityCache.get(cacheKey);
        if (cached && cached.items.length > 0) {
            const top = cached.items[0];
            const ranks: Record<string, { rank?: number; rationale?: string; score: number }> = {};
            cached.items.forEach(item => {
                ranks[item.employeeId] = { rank: item.rank, rationale: item.rationale, score: item.suitabilityScore };
            });
            setSuitabilityRanks(ranks);
            setRecommendation({
                accountId: top.employeeId,
                employeeName: top.fullName,
                reason: top.rationale || `Suitability Score: ${top.suitabilityScore.toFixed(2)} (Cached)`,
                employeeNumber: top.employeeNumber || '',
                rank: top.rank ?? 1,
            });
            return;
        }

        setIsEvaluatingSuitability(true);
        try {
            let items: SuitabilityResponseDTO[] = [];
            if (taskId) {
                const res = await aiService.getSuitability(taskId, 1, 10);
                if (res.data?.isSuccess && res.data?.data?.items) {
                    items = res.data.data.items;
                }
            } else if (deptId) {
                const res = await aiService.getSuitabilityPreview(deptId, classification, 1, 10);
                if (res.data?.isSuccess && res.data?.data?.items) {
                    items = res.data.data.items;
                }
            } else {
                // Company-wide preview across all departments
                const res = await aiService.getSuitabilityPreview(undefined, classification, 1, 20);
                if (res.data?.isSuccess && res.data?.data?.items) {
                    items = res.data.data.items;
                }
            }

            if (items.length > 0) {
                const rankedItems = reRankSuitabilityItems(items);
                suitabilityCache.set(cacheKey, rankedItems);
                const ranks: Record<string, { rank?: number; rationale?: string; score: number }> = {};
                rankedItems.forEach(item => {
                    ranks[item.employeeId] = { rank: item.rank, rationale: item.rationale, score: item.suitabilityScore };
                });
                setSuitabilityRanks(ranks);
                const top = rankedItems[0];
                setRecommendation({
                    accountId: top.employeeId,
                    employeeName: top.fullName,
                    reason: top.rationale || `Suitability Score: ${top.suitabilityScore.toFixed(2)}`,
                    employeeNumber: top.employeeNumber || '',
                    rank: top.rank ?? 1,
                });
            }
        } catch (err) {
            console.error('Failed to evaluate suitability in TaskModal:', err);
        } finally {
            setIsEvaluatingSuitability(false);
        }
    }, [isEvaluatingSuitability, initial, filterDeptId, form.assignedDepartmentId, departments, eligibleEmployees, form.classification]);

    const isCourierUnmapped = useMemo(() => {
        if (!isPreDelivery || !deliveryForm.courierEmployeeId) return false;
        const courierId = deliveryForm.courierEmployeeId.trim().toLowerCase();
        return eligibleEmployees.length > 0 && !eligibleEmployees.some(e =>
            e.accountId.toLowerCase() === courierId ||
            (e.employeeNumber && e.employeeNumber.toLowerCase() === courierId)
        );
    }, [isPreDelivery, deliveryForm.courierEmployeeId, eligibleEmployees]);

    const slaLocked = form.priority === 'Urgent';
    const deadlineRange = getPriorityDeadlineRange(form.priority);
    const quickPicks = getQuickPickOptions(form.priority);

    // Fetch assignable employees, teams, and departments
    useEffect(() => {
        const fetchMeta = async () => {
            try {
                const [empRes, teamRes, deptRes] = await Promise.allSettled([
                    api.get('/api/Task/assignable-users?pageNumber=1&pageSize=100'),
                    api.get('/api/Team?pageNumber=1&pageSize=100'),
                    api.get('/api/Department'),
                ]);

                if (empRes.status === 'fulfilled' && empRes.value?.data) {
                    const body = empRes.value.data;
                    let rawList: any[] = [];
                    if (Array.isArray(body)) {
                        rawList = body;
                    } else if (Array.isArray(body?.data?.items)) {
                        rawList = body.data.items;
                    } else if (Array.isArray(body?.data?.data)) {
                        rawList = body.data.data;
                    } else if (Array.isArray(body?.data)) {
                        rawList = body.data;
                    } else if (Array.isArray(body?.items)) {
                        rawList = body.items;
                    }

                    // Fallback to teamMembers prop if API returned empty
                    if (rawList.length === 0 && Array.isArray(teamMembers) && teamMembers.length > 0) {
                        rawList = teamMembers.map(tm => ({
                            id: tm.accountId,
                            fullName: tm.employeeName,
                            employeeNumber: (tm as any).employeeNumber ?? '',
                            role: tm.role,
                            availabilityStatus: tm.presenceStatus,
                            isAvailable: tm.presenceStatus !== 'Offline' && tm.presenceStatus !== 'On Leave',
                            workload: 0,
                        }));
                    }

                    const mapped: TaskModalWorkloadInfo[] = rawList.map((e: any) => ({
                        accountId: e.id ?? e.accountId ?? e.userId ?? e.UserId ?? '',
                        employeeName: (e.fullName ?? e.FullName ?? e.employeeName ?? e.EmployeeName ?? e.name ?? 'Unknown').trim(),
                        employeeNumber: (e.employeeNumber ?? e.EmployeeNumber ?? (e as any).driverEmployeeId ?? '').trim(),
                        workload: typeof e.workload === 'number' ? e.workload : (e.activeTaskCount ?? 0),
                        department: e.departmentName ?? e.department ?? e.Department ?? '',
                        departmentId: e.departmentId ? String(e.departmentId) : (e.DepartmentId ? String(e.DepartmentId) : ''),
                        teamId: e.teamId ? String(e.teamId) : (e.TeamId ? String(e.TeamId) : ''),
                        teamName: e.teamName ?? e.TeamName ?? '',
                        availabilityStatus: typeof e.availabilityStatus === 'object'
                            ? (e.availabilityStatus?.status ?? (e.availabilityStatus?.isAvailable ? 'Available' : 'Unavailable'))
                            : (e.availabilityStatus ?? e.AvailabilityStatus ?? (e.isAvailable ? 'Active' : 'Unavailable')),
                        isAvailable: typeof e.availabilityStatus === 'object'
                            ? Boolean(e.availabilityStatus?.isAvailable)
                            : (e.isAvailable !== false && e.availabilityStatus !== 'Offline' && e.availabilityStatus !== 'On Leave'),
                    })).filter(e => e.accountId && e.employeeName && e.employeeName !== 'Unknown');

                    setEligibleEmployees(mapped);
                    if (mapped.length > 0) {
                        const available = mapped.filter(e => e.isAvailable);
                        const pool = available.length > 0 ? available : mapped;
                        const best = pool.reduce((acc, curr) => (curr.workload < acc.workload ? curr : acc), pool[0]);
                        setRecommendation({
                            accountId: best.accountId,
                            employeeName: best.employeeName,
                            reason: `Lowest active workload (${best.workload} tasks)`,
                            employeeNumber: best.employeeNumber || '',
                        });

                        // If pre-delivery has a driver/courier ID and assignee/name is not yet selected, match it
                        if (deliveryForm.courierEmployeeId) {
                            const matched = mapped.find(e =>
                                e.accountId.toLowerCase() === deliveryForm.courierEmployeeId.toLowerCase() ||
                                (e.employeeNumber && e.employeeNumber.toLowerCase() === deliveryForm.courierEmployeeId.toLowerCase())
                            );
                            if (matched) {
                                if (!form.assignedTo) {
                                    setForm(prev => ({ ...prev, assignedTo: matched.accountId }));
                                }
                                if (!deliveryForm.courierFullName) {
                                    setDeliveryForm(prev => ({ ...prev, courierFullName: prev.courierFullName || matched.employeeName }));
                                }
                            }
                        }
                    }
                } else if (Array.isArray(teamMembers) && teamMembers.length > 0) {
                    const mapped: TaskModalWorkloadInfo[] = teamMembers.map(tm => ({
                        accountId: tm.accountId,
                        employeeName: tm.employeeName,
                        employeeNumber: (tm as any).employeeNumber ?? '',
                        workload: 0,
                        department: '',
                        departmentId: '',
                        teamId: '',
                        teamName: '',
                        availabilityStatus: tm.presenceStatus,
                        isAvailable: tm.presenceStatus !== 'Offline' && tm.presenceStatus !== 'On Leave',
                    }));
                    setEligibleEmployees(mapped);
                }

                if (teamRes.status === 'fulfilled' && teamRes.value?.data) {
                    const tBody = teamRes.value.data;
                    const tList: any[] = Array.isArray(tBody?.data?.items) ? tBody.data.items : (Array.isArray(tBody?.data) ? tBody.data : (Array.isArray(tBody) ? tBody : []));
                    setTeamsForTask(tList.map((t: any) => ({
                        id: t.id ?? t.teamId,
                        name: t.name ?? t.teamName,
                        memberCount: t.memberCount ?? t.members?.length ?? 0,
                        departmentId: t.departmentId ? String(t.departmentId) : '',
                        departmentName: t.departmentName ?? '',
                        memberIds: t.members?.map((m: any) => m.userId ?? m.id) ?? [],
                    })));
                }

                if (deptRes.status === 'fulfilled' && deptRes.value?.data) {
                    const dBody = deptRes.value.data;
                    const dList: any[] = Array.isArray(dBody?.data?.items) ? dBody.data.items : (Array.isArray(dBody?.data) ? dBody.data : (Array.isArray(dBody) ? dBody : []));
                    setDepartments(dList.map((d: any) => ({
                        id: String(d.departmentId ?? d.id),
                        name: d.name ?? d.departmentName ?? '',
                    })));
                }
            } catch (err) {
                console.error('Failed to load assignable metadata in TaskModal', err);
                if (Array.isArray(teamMembers) && teamMembers.length > 0) {
                    setEligibleEmployees(teamMembers.map(tm => ({
                        accountId: tm.accountId,
                        employeeName: tm.employeeName,
                        workload: 0,
                        department: '',
                        departmentId: '',
                        teamId: '',
                        teamName: '',
                        availabilityStatus: tm.presenceStatus,
                        isAvailable: tm.presenceStatus !== 'Offline' && tm.presenceStatus !== 'On Leave',
                    })));
                }
            }
        };
        fetchMeta();
    }, [teamMembers]);

    // Filtered teams based on department
    const availableTeams = useMemo(() => {
        if (!filterDeptId) return teamsForTask;
        return teamsForTask.filter(t => t.departmentId === filterDeptId);
    }, [teamsForTask, filterDeptId]);

    // Filtered employees based on department and team
    const filteredEmployees = useMemo(() => {
        let list = eligibleEmployees;
        if (filterDeptId) {
            list = list.filter(e => e.departmentId === filterDeptId);
        }
        if (filterTeamId) {
            const team = teamsForTask.find(t => t.id === filterTeamId);
            list = list.filter(e => e.teamId === filterTeamId || (team?.memberIds && team.memberIds.includes(e.accountId)));
        }
        if (singleSearch.trim()) {
            const q = singleSearch.toLowerCase();
            list = list.filter(e =>
                e.employeeName.toLowerCase().includes(q) ||
                (e.department && e.department.toLowerCase().includes(q)) ||
                (e.teamName && e.teamName.toLowerCase().includes(q))
            );
        }

        // Determine the top recommended employee ID (AI suitability rank #1 or initial recommendation)
        let bestId: string | null = recommendation?.accountId ?? null;
        if (Object.keys(suitabilityRanks).length > 0) {
            let lowestRank = Infinity;
            let highestScore = -Infinity;
            for (const emp of list) {
                const info = suitabilityRanks[emp.accountId];
                if (!info) continue;
                const r = info.rank ?? Infinity;
                if (r < lowestRank || (r === lowestRank && (info.score ?? -Infinity) > highestScore)) {
                    lowestRank = r;
                    highestScore = info.score ?? -Infinity;
                    bestId = emp.accountId;
                }
            }
        }

        if (Object.keys(suitabilityRanks).length > 0 || bestId) {
            list = [...list].sort((a, b) => {
                if (bestId) {
                    if (a.accountId === bestId && b.accountId !== bestId) return -1;
                    if (b.accountId === bestId && a.accountId !== bestId) return 1;
                }
                const aiA = suitabilityRanks[a.accountId];
                const aiB = suitabilityRanks[b.accountId];
                if (!aiA && !aiB) return 0;
                if (!aiA) return 1;
                if (!aiB) return -1;
                if (aiA.rank !== undefined && aiB.rank !== undefined && aiA.rank !== aiB.rank) {
                    return aiA.rank - aiB.rank;
                }
                return (aiB.score ?? 0) - (aiA.score ?? 0);
            });
        }
        return list;
    }, [eligibleEmployees, filterDeptId, filterTeamId, singleSearch, teamsForTask, suitabilityRanks, recommendation?.accountId]);

    const topRecommendedId = useMemo(() => {
        const hasAiRanks = Object.keys(suitabilityRanks).length > 0;
        if (hasAiRanks) {
            let topId: string | null = null;
            let lowestRank = Infinity;
            let highestScore = -Infinity;
            for (const emp of filteredEmployees) {
                const info = suitabilityRanks[emp.accountId];
                if (!info) continue;
                const r = info.rank ?? Infinity;
                if (r < lowestRank) {
                    lowestRank = r;
                    highestScore = info.score ?? -Infinity;
                    topId = emp.accountId;
                } else if (r === lowestRank && (info.score ?? -Infinity) > highestScore) {
                    highestScore = info.score ?? -Infinity;
                    topId = emp.accountId;
                }
            }
            return topId;
        }
        return recommendation?.accountId ?? null;
    }, [suitabilityRanks, filteredEmployees, recommendation?.accountId]);

    const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
        const val = e.target.value;
        setForm(prev => ({ ...prev, [k]: val }));
        setFormError('');
        const msg = validateField(k, val);
        setErrors(prev => ({ ...prev, [k]: msg || '' }));
    };

    const validateField = (name: string, val: any): string => {
        if (name === 'taskTitle') {
            if (!val || !val.trim()) return 'Task title is required.';
            if (val.trim().length < 3) return 'Task title must be at least 3 characters.';
            if (val.trim().length > 150) return 'Task title cannot exceed 150 characters.';
        }
        if (name === 'taskDescription') {
            if (!val || !val.trim()) return 'Task description is required.';
            if (val.trim().length < 5) return 'Task description must be at least 5 characters.';
            if (val.trim().length > 2000) return 'Task description cannot exceed 2000 characters.';
        }
        if (name === 'dueAt') {
            if (!val) return 'Due date is required.';
            const d = new Date(val);
            if (isNaN(d.getTime())) return 'Invalid due date.';
            const now = new Date();
            if (d.getTime() <= now.getTime()) return 'Due date cannot be in the past.';
            if (!isDmsDeadlineLocked) {
                if (form.priority === 'High') {
                    const maxHigh = new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000);
                    if (d > maxHigh) return 'High priority deadline must be within 1 to 2 days only from current date.';
                } else if (form.priority === 'Medium') {
                    const maxMed = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
                    if (d > maxMed) return 'Medium priority deadline must be within 1 week (7 days) from current date.';
                }
            }
        }
        if (name === 'priority') {
            if (!val) return 'Priority is required.';
        }
        if (name === 'assignedTo' && form.assignmentScope === 'SingleEmployee') {
            if (!val) return 'Please select an employee.';
        }
        if (name === 'assignedTo' && form.assignmentScope === 'Team') {
            if (!selectedTeamId) return 'Please select a team.';
        }
        if (name === 'assignedDepartmentId' && form.assignmentScope === 'Department') {
            if (!val) return 'Please select a department.';
        }
        return '';
    };

    const validateAll = (): boolean => {
        const errs: Record<string, string> = {
            taskTitle: validateField('taskTitle', form.taskTitle),
            taskDescription: validateField('taskDescription', form.taskDescription),
            dueAt: validateField('dueAt', form.dueAt),
            priority: validateField('priority', form.priority),
        };
        if (form.assignmentScope === 'SingleEmployee') {
            errs.assignedTo = validateField('assignedTo', form.assignedTo);
        } else if (form.assignmentScope === 'Team') {
            errs.assignedTo = validateField('assignedTo', selectedTeamId);
        } else if (form.assignmentScope === 'Department') {
            errs.assignedDepartmentId = validateField('assignedDepartmentId', form.assignedDepartmentId);
        }
        const cleaned = Object.fromEntries(Object.entries(errs).filter(([, v]) => !!v));
        setErrors(cleaned);
        return Object.keys(cleaned).length === 0;
    };

    const handleSave = async () => {
        if (!validateAll()) {
            setFormError('Please resolve the highlighted validation errors before saving.');
            return;
        }
        if (isBusy) return;
        setSubmitting(true);
        setFormError('');

        if (enableDelivery) {
            if (!deliveryForm.recipientName.trim() || !deliveryForm.recipientContact.trim() || !deliveryForm.deliveryAddress.trim()) {
                setFormError('Recipient Full Name, Contact Number, and Delivery Address are required when delivery is enabled.');
                setSubmitting(false);
                return;
            }
        }

        const scopeMap = { SingleEmployee: 0, Team: 1, Department: 2 };
        const prioMap = { Low: 0, Medium: 1, High: 2, Urgent: 3 };

        // Step 5: Detect past delivery deadlines on pre-delivery orders and adjust to a valid future SLA deadline before submission
        let finalDeadline: string | null = null;
        if (form.dueAt) {
            const dueDate = new Date(form.dueAt);
            const now = new Date();
            if (isPreDelivery && dueDate.getTime() <= now.getTime()) {
                const adjusted = getAdjustedSlaDeadline(form.priority, now);
                finalDeadline = adjusted.toISOString();
            } else {
                finalDeadline = dueDate.toISOString();
            }
        }

        const payload: any = {
            title: form.taskTitle.trim(),
            description: form.taskDescription.trim(),
            priorityLevel: prioMap[form.priority] ?? 1,
            classification: 0,
            assignmentScope: scopeMap[form.assignmentScope] ?? 0,
            deadline: finalDeadline,
            isConfidential: form.isConfidential,
            assignedUserIds: form.assignmentScope === 'SingleEmployee' && form.assignedTo ? [form.assignedTo] : [],
            teamId: form.assignmentScope === 'Team' ? selectedTeamId || undefined : undefined,
            assignedDepartmentId: form.assignmentScope === 'Department' ? form.assignedDepartmentId || undefined : undefined,
        };

        if (enableDelivery) {
            payload.deliveryDetails = {
                recipientName: deliveryForm.recipientName.trim(),
                recipientContact: deliveryForm.recipientContact.trim(),
                deliveryAddress: deliveryForm.deliveryAddress.trim(),
                area: deliveryForm.area?.trim() || '',
                senderAddress: deliveryForm.senderAddress?.trim() || 'STARS Operations Office',
                packageDescription: deliveryForm.packageDescription?.trim() || form.taskTitle.trim(),
                specialInstructions: deliveryForm.specialInstructions?.trim() || '',
                courierEmployeeId: deliveryForm.courierEmployeeId?.trim() || '',
                courierFullName: (deliveryForm as any).courierFullName?.trim() || undefined,
                dmsOrderId: (deliveryForm as any).dmsOrderId,
                dmsWaybillNo: (deliveryForm as any).dmsWaybillNo || undefined,
                dmsStatus: (deliveryForm as any).dmsStatus || undefined,
                taskType: (deliveryForm as any).taskType || undefined,
                packageType: (deliveryForm as any).packageType || undefined,
                weight: (deliveryForm as any).weight || undefined,
                itemCount: (deliveryForm as any).itemCount != null ? Number((deliveryForm as any).itemCount) : undefined,
                isHistoricalDeadline,
                originalExpectedDelivery: originalExpectedDelivery || (deliveryForm as any).originalExpectedDelivery || undefined,
            };
        }

        if (supportingEvidenceFiles.length > 0) {
            onFileChange?.(supportingEvidenceFiles);
        }
        try {
            await onSave(payload);
        } catch (err) {
            console.error('TaskModal save error:', err);
        } finally {
            setSubmitting(false);
        }
    };

    // -- Shared field error renderer ---------------------------------------
    const FieldErr = ({ name }: { name: string }) =>
        errors[name] ? (
            <span style={{ fontSize: 11, color: 'var(--status-failed, #ee5d50)', marginTop: 3, display: 'flex', alignItems: 'center', gap: 4 }}>
                <AlertCircle size={11} />{errors[name]}
            </span>
        ) : null;

    // -- Char counter renderer ---------------------------------------------
    const CharCount = ({ value, max }: { value: string; max: number }) => (
        <span style={{
            fontSize: 11, marginTop: 3, display: 'block', textAlign: 'right',
            color: value.length > max * 0.9 ? (value.length >= max ? 'var(--status-failed, #ee5d50)' : '#c05c00') : 'var(--text-secondary)',
        }}>
            {value.length}/{max}
        </span>
    );

    if (hideOverlay) {
        return null;
    }

    const isWideModal = true;

    return (
        <div className="modal-overlay" onClick={isBusy ? undefined : onClose}>
            <div className={`modal-card${isWideModal ? ' modal-card-wide' : ''}${isSinglePage ? ' modal-card-single-page' : ''}`} onClick={e => e.stopPropagation()}>
                <div className="modal-header">
                    <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <h3 style={{ margin: 0 }}>{mode === 'new' ? (isPreDelivery ? 'Create Pre-Delivery Task' : 'Create New Task') : 'Edit Task'}</h3>
                            {isPreDelivery && (
                                <span className="pre-delivery-modal-badge">
                                    <Truck size={13} /> Pre-Delivery Order
                                    {deliveryForm.dmsWaybillNo ? ` • WB: ${deliveryForm.dmsWaybillNo}` : ''}
                                </span>
                            )}
                        </div>
                        <p className="modal-subtitle">
                            {mode === 'new'
                                ? (isPreDelivery
                                    ? 'Validate and assign this DMS order to create a STARS operational task before dispatch.'
                                    : 'Fill in the details to create a new task.')
                                : 'Update the task details below.'}
                        </p>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <button
                            type="button"
                            className="icon-btn"
                            title={isSinglePage ? "Restore standard size" : "Expand to single page view"}
                            onClick={() => setIsSinglePage(prev => !prev)}
                        >
                            {isSinglePage ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
                        </button>
                        <button className="icon-btn" onClick={isBusy ? undefined : onClose} disabled={isBusy} aria-label="Close modal"><X size={16} /></button>
                    </div>
                </div>

                <div className="modal-form">
                    <div className="modal-grid-layout">
                        {/* Left Column: Task Details & Documentation */}
                        <div className="modal-grid-column">
                            <div className="modal-section-card">
                                <div className="modal-section-title">
                                    <FileText size={14} /> Task Information
                                </div>

                                {/* -- Task Title -- */}
                                <div className="field">
                                    <div className="ai-suggest-label-row">
                                        <label style={{ marginBottom: 0 }}>Task Title <span style={{ color: 'var(--status-failed, #ee5d50)' }}>*</span></label>
                                        <AiTextSuggestButton mode="title" state={aiTitleSuggest} />
                                    </div>
                                    <input
                                        value={form.taskTitle}
                                        onChange={set('taskTitle')}
                                        placeholder="e.g. Route planning update"
                                        className={errors.taskTitle ? 'input-error' : ''}
                                        maxLength={150}
                                        style={{ outline: 'none' }}
                                    />
                                    <AiTextSuggestPreview
                                        mode="title"
                                        state={aiTitleSuggest}
                                        onApply={val => {
                                            setForm(p => ({ ...p, taskTitle: val }));
                                            setErrors(p => ({ ...p, taskTitle: validateField('taskTitle', val) }));
                                        }}
                                    />
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                        <FieldErr name="taskTitle" />
                                        {!errors.taskTitle && form.taskTitle.trim().length >= 3 && (() => {
                                            const preview = mode === 'new' ? resolveIncrementalTitlePreview(form.taskTitle, existingTitles) : '';
                                            if (preview && preview !== form.taskTitle.trim()) {
                                                return (
                                                    <span style={{ fontSize: 11, color: '#0284c7', marginTop: 3, display: 'flex', alignItems: 'center', gap: 4 }}>
                                                        <Info size={11} /> Existing title found: will create as &quot;<strong>{preview}</strong>&quot;
                                                    </span>
                                                );
                                            }
                                            return <span style={{ fontSize: 11, color: 'var(--status-active)', marginTop: 3 }}>✓ Looks good</span>;
                                        })()}
                                        <CharCount value={form.taskTitle} max={150} />
                                    </div>
                                </div>

                                {/* -- Description -- */}
                                <div className="field">
                                    <div className="ai-suggest-label-row">
                                        <label style={{ marginBottom: 0 }}>Description <span style={{ color: 'var(--status-failed, #ee5d50)' }}>*</span></label>
                                        <AiTextSuggestButton mode="description" state={aiDescSuggest} />
                                    </div>
                                    <textarea
                                        value={form.taskDescription}
                                        onChange={set('taskDescription')}
                                        placeholder="Describe the task..."
                                        rows={3}
                                        className={errors.taskDescription ? 'input-error' : ''}
                                        maxLength={2000}
                                    />
                                    <AiTextSuggestPreview
                                        mode="description"
                                        state={aiDescSuggest}
                                        onApply={val => {
                                            setForm(p => ({ ...p, taskDescription: val }));
                                            setErrors(p => ({ ...p, taskDescription: validateField('taskDescription', val) }));
                                        }}
                                    />
                                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                        <FieldErr name="taskDescription" />
                                        <CharCount value={form.taskDescription} max={2000} />
                                    </div>
                                </div>

                                {/* -- Due Date + Priority -- */}
                                <div className="field-row">
                                    <div className="field">
                                        <label>
                                            Due Date <span style={{ color: 'var(--status-failed, #ee5d50)' }}>*</span>
                                            {isDmsDeadlineLocked && (
                                                <span style={{ fontSize: 10, fontWeight: 700, color: '#0369a1', background: '#e0f2fe', padding: '1px 6px', borderRadius: 4, marginLeft: 6 }}>
                                                    🔒 DMS PRE-SET DEADLINE
                                                </span>
                                            )}
                                            {isPreDelivery && isHistoricalDeadline && (
                                                <span style={{ fontSize: 10, fontWeight: 700, color: '#b45309', background: '#fef3c7', padding: '1px 6px', borderRadius: 4, marginLeft: 6 }}>
                                                    ⚡ PAST DMS DATE ADJUSTED TO SLA
                                                </span>
                                            )}
                                            {isPreDelivery && !hasDmsDeadline && !isHistoricalDeadline && (
                                                <span style={{ fontSize: 10, fontWeight: 700, color: '#d97706', background: '#fef3c7', padding: '1px 6px', borderRadius: 4, marginLeft: 6 }}>
                                                    ⚠️ DMS DEADLINE MISSING — PLEASE SET
                                                </span>
                                            )}
                                            {!isDmsDeadlineLocked && deadlineRange.maxDate && (
                                                <span style={{ fontSize: 10, fontWeight: 700, color: '#0284c7', background: 'rgba(2,132,199,0.08)', padding: '1px 6px', borderRadius: 4, marginLeft: 6 }}>
                                                    Max: {deadlineRange.maxDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                                                </span>
                                            )}
                                        </label>
                                        <input
                                            type="datetime-local"
                                            value={form.dueAt}
                                            onChange={(slaLocked || isDmsDeadlineLocked) ? undefined : set('dueAt')}
                                            min={isDmsDeadlineLocked ? undefined : deadlineRange.min}
                                            max={isDmsDeadlineLocked ? undefined : deadlineRange.max}
                                            readOnly={slaLocked || isDmsDeadlineLocked}
                                            disabled={isDmsDeadlineLocked}
                                            className={`${errors.dueAt ? 'input-error' : form.dueAt ? 'input-success' : ''}${(slaLocked || isDmsDeadlineLocked) ? ' input-sla-locked' : ''}`}
                                            style={(slaLocked || isDmsDeadlineLocked) ? { background: '#f8fafc', cursor: 'not-allowed', opacity: 0.85 } : {}}
                                        />
                                        <FieldErr name="dueAt" />
                                        {isDmsDeadlineLocked ? (
                                            <div>
                                                <span style={{ fontSize: 11, color: '#0369a1', marginTop: 3, display: 'block' }}>
                                                    Deadline is synchronized and pre-set from DMS.
                                                </span>
                                                <div className="dms-deadline-dateonly-display" data-testid="dms-dateonly-display" style={{ marginTop: 4, display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: '#0369a1' }}>
                                                    <Calendar size={13} />
                                                    <span>DMS Delivery Deadline: {formatDateOnly(form.dueAt)}</span>
                                                </div>
                                            </div>
                                        ) : isPreDelivery && isHistoricalDeadline ? (
                                            <span style={{ fontSize: 11, color: '#b45309', marginTop: 3, display: 'block' }}>
                                                Original DMS expected delivery has passed. Automatically adjusted to a valid future SLA deadline.
                                            </span>
                                        ) : isPreDelivery && !hasDmsDeadline ? (
                                            <span style={{ fontSize: 11, color: '#b45309', marginTop: 3, display: 'block' }}>
                                                DMS order has no expected delivery date. Please select a deadline manually or use a quick-pick option.
                                            </span>
                                        ) : deadlineRange.helperText && (
                                            <span style={{ fontSize: 11, color: slaLocked ? '#7c1d1d' : 'var(--text-secondary)', marginTop: 3, display: 'block' }}>
                                                {deadlineRange.helperText}
                                            </span>
                                        )}
                                        {quickPicks.length > 0 && !slaLocked && !isDmsDeadlineLocked && (
                                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
                                                <span style={{ fontSize: 10, color: 'var(--text-secondary)', alignSelf: 'center', marginRight: 2 }}>Quick:</span>
                                                {quickPicks.map(qp => (
                                                    <button
                                                        key={qp.label}
                                                        type="button"
                                                        onClick={() => {
                                                            const target = new Date(Date.now() + qp.hours * 60 * 60 * 1000);
                                                            const formatted = formatDateForInput(target);
                                                            setForm(p => ({ ...p, dueAt: formatted }));
                                                            setErrors(p => ({ ...p, dueAt: '' }));
                                                        }}
                                                        style={{
                                                            fontSize: 10.5,
                                                            padding: '2px 7px',
                                                            borderRadius: 4,
                                                            border: '1px solid #cbd5e1',
                                                            background: '#f8fafc',
                                                            color: '#334155',
                                                            cursor: 'pointer',
                                                            fontWeight: 500
                                                        }}
                                                    >
                                                        {qp.label}
                                                    </button>
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                    <div className="field">
                                        <label>
                                            Priority <span style={{ color: 'var(--status-failed, #ee5d50)' }}>*</span>
                                        </label>
                                        <select
                                            value={form.priority}
                                            onChange={e => {
                                                const val = e.target.value as Priority;
                                                const range = getPriorityDeadlineRange(val);
                                                let newDueAt = form.dueAt;
                                                if (val === 'Urgent') {
                                                    const sla = new Date(Date.now() + 24 * 60 * 60 * 1000);
                                                    newDueAt = formatDateForInput(sla);
                                                } else if (range.maxDate && form.dueAt) {
                                                    const curr = new Date(form.dueAt);
                                                    if (curr > range.maxDate) {
                                                        newDueAt = formatDateForInput(range.maxDate);
                                                    }
                                                }
                                                setForm(prev => ({ ...prev, priority: val, dueAt: newDueAt }));
                                                setFormError('');
                                                const msg = validateField('priority', val);
                                                setErrors(prev => ({ ...prev, priority: msg || '', dueAt: '' }));
                                            }}
                                            className={errors.priority ? 'input-error' : ''}
                                        >
                                            <option value="">Select priority</option>
                                            <option value="Urgent">🔴 Urgent</option>
                                            <option value="High">🟠 High (1-2 days)</option>
                                            <option value="Medium">🟡 Medium (within 1 week)</option>
                                            <option value="Low">🟢 Low (any future date)</option>
                                        </select>
                                        <FieldErr name="priority" />
                                        {!errors.priority && form.priority && (
                                            <span style={{
                                                fontSize: 11, marginTop: 3, display: 'block',
                                                color: form.priority === 'Urgent' ? '#7c1d1d' : form.priority === 'High' ? 'var(--status-failed)' : form.priority === 'Medium' ? 'var(--status-pending)' : 'var(--status-active)',
                                            }}>
                                                {form.priority === 'Urgent' && '🔴 Urgent — 24h SLA enforced'}
                                                {form.priority === 'High' && '🟠 High — Deadline restricted to 1–2 days'}
                                                {form.priority === 'Medium' && '🟡 Medium — Deadline restricted to 1 week'}
                                                {form.priority === 'Low' && '🟢 Low — Any future deadline allowed'}
                                            </span>
                                        )}
                                    </div>
                                </div>

                                {/* -- Task Category -- */}
                                <div className="field">
                                    <label>Task Category <span style={{ fontSize: 11, color: '#94a3b8', fontWeight: 400 }}>(optional)</span></label>
                                    <select
                                        value={form.taskCategory}
                                        onChange={set('taskCategory')}
                                    >
                                        <option value="">Select category</option>
                                        <option value="Operations">Operations</option>
                                        <option value="Logistics">Logistics</option>
                                        <option value="IT & Admin">IT & Admin</option>
                                        <option value="Customer Service">Customer Service</option>
                                        <option value="Maintenance">Maintenance</option>
                                        <option value="Other">Other</option>
                                    </select>
                                </div>
                            </div>

                            <div className="modal-section-card">
                                <div className="modal-section-title">
                                    <Lock size={14} /> Documentation &amp; Security
                                </div>

                                {/* -- Supporting Document -- */}
                                <div className="field">
                                    <label>Supporting Document <span style={{ fontSize: 11, color: '#94a3b8', fontWeight: 400 }}>(optional) — select one or more files</span></label>
                                    {initial.supportingEvidenceUrl && supportingEvidenceFiles.length === 0 && (
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4, padding: '8px 12px', background: 'rgba(67,24,255,0.04)', border: '1px solid rgba(67,24,255,0.15)', borderRadius: 8, marginBottom: 8 }}>
                                            <span style={{ fontSize: 12, color: 'var(--primary)', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                                {(initial.supportingEvidenceUrl.split('/').pop() || '').replace(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}_/i, '')}
                                            </span>
                                            <button
                                                type="button"
                                                onClick={() => window.open(initial.supportingEvidenceUrl, '_blank')}
                                                style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--primary)', padding: 4, fontSize: 11, fontWeight: 600 }}
                                            >
                                                View
                                            </button>
                                        </div>
                                    )}
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4 }}>
                                        <input
                                            ref={fileInputRef}
                                            type="file"
                                            multiple
                                            accept=".pdf,.docx,.xlsx,.jpg,.png"
                                            onChange={e => {
                                                const files = Array.from(e.target.files ?? []);
                                                if (fileInputRef.current) fileInputRef.current.value = '';
                                                if (files.length === 0) return;
                                                const allowed = ['pdf', 'docx', 'xlsx', 'jpg', 'png'];
                                                for (const file of files) {
                                                    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
                                                    if (!allowed.includes(ext)) {
                                                        setFormError(`Invalid file format "${file.name}". Allowed: PDF, DOCX, XLSX, JPG, PNG.`);
                                                        return;
                                                    }
                                                    if (file.size > 20 * 1024 * 1024) {
                                                        setFormError(`File "${file.name}" exceeds the maximum size of 20MB.`);
                                                        return;
                                                    }
                                                }
                                                setFormError('');
                                                const existingKeys = new Set(supportingEvidenceFiles.map(f => `${f.name}-${f.size}`));
                                                const newUnique = files.filter(f => !existingKeys.has(`${f.name}-${f.size}`));
                                                const updated = [...supportingEvidenceFiles, ...newUnique];
                                                setSupportingEvidenceFiles(updated);
                                                onFileChange?.(updated);
                                            }}
                                            style={{ display: supportingEvidenceFiles.length > 0 ? 'none' : 'block', flex: 1, fontSize: 13 }}
                                        />
                                    </div>
                                    {supportingEvidenceFiles.length > 0 ? (
                                        <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 6 }}>
                                            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                                {supportingEvidenceFiles.map((file, idx) => (
                                                    <div key={`${file.name}-${idx}`} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', background: 'rgba(0,169,157,0.05)', border: '1px solid rgba(0,169,157,0.18)', borderRadius: 6 }}>
                                                        <span style={{ fontSize: 11, color: 'var(--status-active)', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                                            ✓ {file.name} ({(file.size / 1024 / 1024).toFixed(1)} MB)
                                                        </span>
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                const next = supportingEvidenceFiles.filter((_, i) => i !== idx);
                                                                setSupportingEvidenceFiles(next);
                                                                onFileChange?.(next);
                                                            }}
                                                            style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#ee5d50', padding: 2 }}
                                                            aria-label={`Remove ${file.name}`}
                                                        >
                                                            <X size={14} />
                                                        </button>
                                                    </div>
                                                ))}
                                            </div>
                                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 2 }}>
                                                <button
                                                    type="button"
                                                    onClick={() => fileInputRef.current?.click()}
                                                    style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '5px 12px', fontSize: 12, fontWeight: 600, color: 'var(--primary, #0284c7)', background: 'rgba(2, 132, 199, 0.08)', border: '1px dashed rgba(2, 132, 199, 0.4)', borderRadius: 6, cursor: 'pointer' }}
                                                >
                                                    <Plus size={13} /> Upload more
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        setSupportingEvidenceFiles([]);
                                                        onFileChange?.([]);
                                                        if (fileInputRef.current) fileInputRef.current.value = '';
                                                    }}
                                                    style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#ee5d50', padding: 4, fontSize: 11, fontWeight: 600 }}
                                                >
                                                    Clear all
                                                </button>
                                            </div>
                                            <span style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>
                                                {supportingEvidenceFiles.length} file{supportingEvidenceFiles.length === 1 ? '' : 's'} selected — uploaded after the task is saved.
                                            </span>
                                        </div>
                                    ) : initial.supportingEvidenceUrl ? (
                                        <span style={{ fontSize: 11, color: '#94a3b8', marginTop: 3, display: 'block' }}>
                                            Leave empty to keep current file. Select new files above to add attachments.
                                        </span>
                                    ) : null}
                                </div>

                                {/* -- Confidential Task Toggle -- */}
                                <label className={`conf-card${form.isConfidential ? ' active' : ''}`} style={{ marginBottom: 12 }}>
                                    <input type="checkbox" checked={form.isConfidential}
                                        onChange={e => setForm(prev => ({ ...prev, isConfidential: e.target.checked }))} />
                                    <div className="conf-card-body">
                                        <div className="conf-label-row">
                                            <span className="conf-icon">
                                                <Lock size={14} color={form.isConfidential ? '#ee5d50' : 'var(--text-secondary)'} />
                                            </span>
                                            <span className="conf-title">Confidential Task</span>
                                            {form.isConfidential && <span className="conf-badge">Restricted</span>}
                                        </div>
                                        <span className="conf-desc">
                                            {form.isConfidential ? (
                                                <>Only <strong>Coordinators</strong> &amp; <strong>Manager</strong> can view this task</>
                                            ) : (
                                                'Restrict visibility to Coordinators and Manager only'
                                            )}
                                        </span>
                                    </div>
                                </label>

                                {/* -- Remarks (edit mode only) -- */}
                                {mode === 'edit' && (
                                    <div className="field" style={{ marginBottom: 0 }}>
                                        <label>Remarks</label>
                                        <input
                                            value={form.taskRemarks}
                                            onChange={set('taskRemarks')}
                                            placeholder="Optional remarks..."
                                            maxLength={200}
                                        />
                                        <CharCount value={form.taskRemarks} max={200} />
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* Right Column: Operational Assignment & DMS Details */}
                        <div className="modal-grid-column">
                            {/* -- Assignment Scope -- */}
                            <div className="modal-section-card">
                                <div className="modal-section-title">
                                    <Users size={14} /> Operational Assignment
                                </div>

                                <div className="scope-selector">
                                    {(['SingleEmployee', 'Team', 'Department'] as const).map(scope => (
                                        <label
                                            key={scope}
                                            className={`scope-option${form.assignmentScope === scope ? ' active' : ''}`}
                                            onClick={() => {
                                                setForm(prev => ({ ...prev, assignmentScope: scope, assignedDepartmentId: '' }));
                                                setErrors(prev => ({ ...prev, assignmentScope: '', assignedTo: '', assignedDepartmentId: '' }));
                                                setSelectedTeamId('');
                                            }}
                                        >
                                            <input type="radio" name="scope" value={scope}
                                                checked={form.assignmentScope === scope}
                                                onChange={() => { }} />
                                            {scope === 'SingleEmployee' ? <UserCircle2 className="scope-icon" /> : scope === 'Team' ? <Users className="scope-icon" /> : <Building className="scope-icon" />}
                                            {scope === 'SingleEmployee' ? 'Single' : scope === 'Team' ? 'Team' : 'Department'}
                                        </label>
                                    ))}
                                </div>

                                {/* -- SingleEmployee: pick one user -- */}
                                {form.assignmentScope === 'SingleEmployee' && (
                                    <div className="emp-picker-section">
                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                                            <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                                                Employee Selection
                                            </span>
                                            <button
                                                type="button"
                                                className="evaluate-suitability-btn"
                                                onClick={handleEvaluateSuitability}
                                                disabled={isEvaluatingSuitability}
                                                title="Evaluate employee suitability with AI"
                                                style={{
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    gap: 5,
                                                    padding: '3px 9px',
                                                    fontSize: 11,
                                                    fontWeight: 600,
                                                    color: '#ffffff',
                                                    background: 'var(--primary, #0284c7)',
                                                    border: 'none',
                                                    borderRadius: 5,
                                                    cursor: isEvaluatingSuitability ? 'not-allowed' : 'pointer',
                                                }}
                                            >
                                                {isEvaluatingSuitability ? (
                                                    <>
                                                        <Loader2 size={12} className="spin" />
                                                        <span>Evaluating...</span>
                                                    </>
                                                ) : (
                                                    <>
                                                        <Zap size={12} />
                                                        <span>Evaluate Suitability</span>
                                                    </>
                                                )}
                                            </button>
                                        </div>
                                        {isCourierUnmapped && (
                                            <div
                                                className="unmapped-courier-banner"
                                                style={{
                                                    display: 'flex',
                                                    alignItems: 'center',
                                                    justifyContent: 'space-between',
                                                    padding: '10px 14px',
                                                    background: 'rgba(217, 119, 6, 0.08)',
                                                    border: '1px solid rgba(217, 119, 6, 0.3)',
                                                    borderRadius: 8,
                                                    marginBottom: 10,
                                                    fontSize: 12,
                                                    color: '#92400e',
                                                    gap: 10,
                                                }}
                                            >
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                                    <AlertCircle size={16} color="#d97706" style={{ flexShrink: 0 }} />
                                                    <div>
                                                        <strong style={{ display: 'block', color: '#b45309' }}>Unmapped DMS Courier</strong>
                                                        <span>
                                                            DMS driver ID <strong>"{deliveryForm.courierEmployeeId}"</strong> is not recognized in STARS. Please select an active courier or employee below.
                                                        </span>
                                                    </div>
                                                </div>
                                                {recommendation && (
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            const recEmp = eligibleEmployees.find(e => e.accountId === recommendation.accountId);
                                                            setForm(prev => ({ ...prev, assignedTo: recommendation.accountId }));
                                                            setDeliveryForm(prev => ({
                                                                ...prev,
                                                                courierEmployeeId: recEmp?.employeeNumber || recommendation.employeeNumber || recommendation.employeeName || recommendation.accountId,
                                                                courierFullName: recEmp?.employeeName || recommendation.employeeName,
                                                            }));
                                                            setErrors(prev => ({ ...prev, assignedTo: '' }));
                                                        }}
                                                        style={{
                                                            background: '#d97706',
                                                            color: '#ffffff',
                                                            border: 'none',
                                                            borderRadius: 6,
                                                            padding: '6px 12px',
                                                            fontSize: 11,
                                                            fontWeight: 600,
                                                            cursor: 'pointer',
                                                            whiteSpace: 'nowrap',
                                                            flexShrink: 0,
                                                        }}
                                                    >
                                                        Assign Recommended
                                                    </button>
                                                )}
                                            </div>
                                        )}
                                        {recommendation && (
                                            <div className="emp-picker-rec-banner" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                                    <Lightbulb size={13} />
                                                    <span>Recommended: <strong>{recommendation.employeeName}</strong> {recommendation.rank ? `(Rank #${recommendation.rank})` : ''} — {recommendation.reason}</span>
                                                </div>
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        setForm(prev => ({ ...prev, assignedTo: recommendation.accountId }));
                                                        setErrors(prev => ({ ...prev, assignedTo: '' }));
                                                    }}
                                                    style={{
                                                        background: 'none',
                                                        border: '1px solid currentColor',
                                                        borderRadius: 4,
                                                        padding: '2px 8px',
                                                        fontSize: 11,
                                                        fontWeight: 600,
                                                        cursor: 'pointer',
                                                        color: 'inherit',
                                                    }}
                                                >
                                                    Assign
                                                </button>
                                            </div>
                                        )}
                                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 8 }}>
                                            <div>
                                                <label style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 2, display: 'block' }}>Department Filter</label>
                                                <select
                                                    value={filterDeptId}
                                                    onChange={e => {
                                                        setFilterDeptId(e.target.value);
                                                        setFilterTeamId('');
                                                    }}
                                                    style={{ width: '100%', fontSize: 12, padding: '6px 8px', borderRadius: 6, border: '1px solid var(--border)' }}
                                                >
                                                    <option value="">All Departments</option>
                                                    {departments.map(d => (
                                                        <option key={d.id} value={d.id}>{d.name}</option>
                                                    ))}
                                                </select>
                                            </div>
                                            <div>
                                                <label style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 2, display: 'block' }}>Team Filter</label>
                                                <select
                                                    value={filterTeamId}
                                                    onChange={e => setFilterTeamId(e.target.value)}
                                                    style={{ width: '100%', fontSize: 12, padding: '6px 8px', borderRadius: 6, border: '1px solid var(--border)' }}
                                                >
                                                    <option value="">All Teams {filterDeptId ? 'in Department' : ''}</option>
                                                    {availableTeams.map(t => (
                                                        <option key={t.id} value={t.id}>{t.name} ({t.memberCount})</option>
                                                    ))}
                                                </select>
                                            </div>
                                        </div>
                                        <input
                                            type="text"
                                            className="emp-picker-search"
                                            placeholder="Search employees…"
                                            value={singleSearch}
                                            onChange={e => setSingleSearch(e.target.value)}
                                        />
                                        {filteredEmployees.length > 0 ? (
                                            <div className="emp-picker-list">
                                                {filteredEmployees.map(e => {
                                                    const isSelected = form.assignedTo === e.accountId;
                                                    const recInfo = suitabilityRanks[e.accountId];
                                                    const isRecommended = Boolean(topRecommendedId && topRecommendedId === e.accountId);
                                                    const disabled = !e.isAvailable;
                                                    return (
                                                        <div key={e.accountId}
                                                            className={`emp-picker-row${isSelected ? ' selected' : ''}${isRecommended && !isSelected ? ' recommended' : ''}${disabled ? ' disabled' : ''}`}
                                                            onClick={() => {
                                                                if (disabled) return;
                                                                setForm(prev => ({ ...prev, assignedTo: e.accountId }));
                                                                setErrors(prev => ({ ...prev, assignedTo: '' }));
                                                            }}
                                                        >
                                                            <input type="radio" name="singleEmp" className="emp-picker-radio" checked={isSelected} disabled={disabled} onChange={() => { }} />
                                                            <div className="emp-picker-info">
                                                                <span className="emp-picker-name">{e.employeeName}</span>
                                                                <div className="emp-picker-meta">
                                                                    <span className={`emp-picker-dot ${e.isAvailable ? 'active' : e.availabilityStatus === 'Offline' ? 'offline' : 'leave'}`} />
                                                                    <span>{e.availabilityStatus}</span>
                                                                    <span>{e.workload} tasks</span>
                                                                    {e.department && <span style={{ color: '#64748b' }}>• {e.department}</span>}
                                                                    {e.teamName && <span style={{ color: '#0284c7' }}>• {e.teamName}</span>}
                                                                </div>
                                                                {recInfo?.rationale && (
                                                                    <div className="emp-picker-rationale" style={{ fontSize: 10, color: 'var(--teal-dark, #007A72)', marginTop: 2, display: 'flex', alignItems: 'center', gap: 4 }}>
                                                                        <Lightbulb size={10} />
                                                                        <span>{recInfo.rationale}</span>
                                                                    </div>
                                                                )}
                                                            </div>
                                                            {recInfo?.rank && <span className="emp-picker-tag" style={{ background: 'rgba(0, 169, 157, 0.12)', color: 'var(--teal, #00A99D)', fontWeight: 700 }}>#{recInfo.rank}</span>}
                                                            {isRecommended && <span className="emp-picker-tag best">Best pick</span>}
                                                            {isSelected && <span className="emp-picker-tag selected-tag"><CheckCircle2 size={11} /> Selected</span>}
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        ) : (
                                            <div className="emp-picker-empty">No eligible employees found for assignment matching filters.</div>
                                        )}
                                        <FieldErr name="assignedTo" />
                                        {!errors.assignedTo && form.assignedTo && (
                                            <span className="emp-picker-confirm"><CheckCircle2 size={12} /> {eligibleEmployees.find(e => e.accountId === form.assignedTo)?.employeeName ?? 'Employee'} assigned</span>
                                        )}
                                    </div>
                                )}

                                {/* -- Team: pick a team from Team Management -- */}
                                {form.assignmentScope === 'Team' && (
                                    <div className="field" style={{ marginBottom: 0 }}>
                                        <div style={{ marginBottom: 8 }}>
                                            <label style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 2, display: 'block' }}>Department Filter</label>
                                            <select
                                                value={filterDeptId}
                                                onChange={e => {
                                                    setFilterDeptId(e.target.value);
                                                    setSelectedTeamId('');
                                                }}
                                                style={{ width: '100%', fontSize: 12, padding: '6px 8px', borderRadius: 6, border: '1px solid var(--border)' }}
                                            >
                                                <option value="">All Departments</option>
                                                {departments.map(d => (
                                                    <option key={d.id} value={d.id}>{d.name}</option>
                                                ))}
                                            </select>
                                        </div>
                                        <label>Team <span style={{ color: 'var(--status-failed, #ee5d50)' }}>*</span></label>
                                        <select
                                            value={selectedTeamId}
                                            onChange={e => { setSelectedTeamId(e.target.value); setErrors(prev => ({ ...prev, assignedTo: '' })); }}
                                            className={errors.assignedTo ? 'input-error' : ''}
                                        >
                                            <option value="">Select team</option>
                                            {availableTeams.map(t => (
                                                <option key={t.id} value={t.id}>{t.name} ({t.memberCount} member{t.memberCount !== 1 ? 's' : ''}){t.departmentName ? ` — ${t.departmentName}` : ''}</option>
                                            ))}
                                        </select>
                                        {availableTeams.length === 0 && (
                                            <div style={{ fontSize: 11, color: 'var(--status-warn, #d97706)', marginTop: 4 }}>
                                                None — no teams {filterDeptId ? 'under selected department' : 'created yet'}.
                                            </div>
                                        )}
                                        <FieldErr name="assignedTo" />
                                        {!errors.assignedTo && selectedTeamId && (
                                            <span className="emp-picker-confirm"><CheckCircle2 size={12} /> Assigned to team: {teamsForTask.find(t => t.id === selectedTeamId)?.name ?? ''}</span>
                                        )}
                                    </div>
                                )}

                                {/* -- Department: pick a department -- */}
                                {form.assignmentScope === 'Department' && (
                                    <div className="field" style={{ marginBottom: 0 }}>
                                        <label>Target Department <span style={{ color: 'var(--status-failed, #ee5d50)' }}>*</span></label>
                                        <select
                                            value={form.assignedDepartmentId}
                                            onChange={e => { setForm(prev => ({ ...prev, assignedDepartmentId: e.target.value })); setErrors(prev => ({ ...prev, assignedDepartmentId: '' })); }}
                                            className={errors.assignedDepartmentId ? 'input-error' : ''}
                                        >
                                            <option value="">Select department</option>
                                            {departments.map(d => (
                                                <option key={d.id} value={d.id}>{d.name}</option>
                                            ))}
                                        </select>
                                        <FieldErr name="assignedDepartmentId" />
                                    </div>
                                )}
                            </div>

                            {/* -- DMS Delivery Details Card -- */}
                            <div className="modal-section-card" style={{ border: enableDelivery ? '1.5px solid var(--primary, #0284c7)' : '1px solid var(--border, #e2e8f0)', background: enableDelivery ? 'rgba(2, 132, 199, 0.03)' : 'var(--bg-surface)' }}>
                                <div className="modal-section-title" style={{ justifyContent: 'space-between' }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                        <Truck size={14} color="var(--primary, #0284c7)" />
                                        <span>DMS Delivery Dispatch</span>
                                    </div>
                                    {isPreDelivery && (
                                        <span style={{ fontSize: 10, background: 'rgba(2,132,199,0.1)', color: '#0284c7', padding: '2px 6px', borderRadius: 4, textTransform: 'none', fontWeight: 600 }}>Required for Pre-Delivery</span>
                                    )}
                                </div>

                                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontWeight: 600, fontSize: 13, color: 'var(--text-primary)', margin: '0 0 8px 0' }}>
                                    <input
                                        type="checkbox"
                                        checked={enableDelivery}
                                        onChange={e => {
                                            const checked = e.target.checked;
                                            setEnableDelivery(checked);
                                            if (checked && !deliveryForm.packageDescription) {
                                                setDeliveryForm(prev => ({ ...prev, packageDescription: form.taskTitle }));
                                            }
                                        }}
                                    />
                                    <span>Require Delivery via DMS (Auto-Generate Waybill)</span>
                                </label>
                                <p style={{ margin: '0 0 12px 24px', fontSize: 11, color: 'var(--text-secondary)' }}>
                                    Attach recipient drop-off address and parcel details for automatic DMS dispatch.
                                </p>

                                {enableDelivery && (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                                            <div className="field" style={{ margin: 0 }}>
                                                <label style={{ fontSize: 11 }}>Recipient Full Name <span style={{ color: 'var(--status-failed, #ee5d50)' }}>*</span></label>
                                                <input
                                                    value={deliveryForm.recipientName}
                                                    onChange={e => setDeliveryForm(prev => ({ ...prev, recipientName: e.target.value }))}
                                                    placeholder="e.g. Engr. Roberto Cruz"
                                                    style={{ fontSize: 12 }}
                                                />
                                            </div>
                                            <div className="field" style={{ margin: 0 }}>
                                                <label style={{ fontSize: 11 }}>Recipient Contact Number <span style={{ color: 'var(--status-failed, #ee5d50)' }}>*</span></label>
                                                <input
                                                    value={deliveryForm.recipientContact}
                                                    onChange={e => setDeliveryForm(prev => ({ ...prev, recipientContact: e.target.value }))}
                                                    placeholder="e.g. 09171234567"
                                                    style={{ fontSize: 12 }}
                                                />
                                            </div>
                                        </div>
                                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                                            <div className="field" style={{ margin: 0 }}>
                                                <label style={{ fontSize: 11 }}>Area / City</label>
                                                <input
                                                    value={deliveryForm.area}
                                                    onChange={e => setDeliveryForm(prev => ({ ...prev, area: e.target.value }))}
                                                    placeholder="e.g. Taguig, Makati"
                                                    style={{ fontSize: 12 }}
                                                />
                                            </div>
                                            <div className="field" style={{ margin: 0 }}>
                                                <label style={{ fontSize: 11 }}>Sender / Pickup Address</label>
                                                <input
                                                    value={deliveryForm.senderAddress}
                                                    onChange={e => setDeliveryForm(prev => ({ ...prev, senderAddress: e.target.value }))}
                                                    placeholder="e.g. STARS Operations Office"
                                                    style={{ fontSize: 12 }}
                                                />
                                            </div>
                                        </div>
                                        <div className="field" style={{ margin: 0 }}>
                                            <label style={{ fontSize: 11 }}>Delivery Destination Address <span style={{ color: 'var(--status-failed, #ee5d50)' }}>*</span></label>
                                            <textarea
                                                rows={2}
                                                value={deliveryForm.deliveryAddress}
                                                onChange={e => setDeliveryForm(prev => ({ ...prev, deliveryAddress: e.target.value }))}
                                                placeholder="e.g. Tower 2, High Street South, Bonifacio Global City, Taguig"
                                                style={{ fontSize: 12 }}
                                            />
                                        </div>
                                        <div className="field" style={{ margin: 0 }}>
                                            <label style={{ fontSize: 11 }}>Package Description</label>
                                            <input
                                                value={deliveryForm.packageDescription}
                                                onChange={e => setDeliveryForm(prev => ({ ...prev, packageDescription: e.target.value }))}
                                                placeholder="e.g. Confidential Project Dossier"
                                                style={{ fontSize: 12 }}
                                            />
                                        </div>
                                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                                            <div className="field" style={{ margin: 0 }}>
                                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                                    <label style={{ fontSize: 11 }}>Courier Employee ID (Optional)</label>
                                                    {isPreDelivery && isCourierUnmapped && (
                                                        <span style={{ fontSize: 10, color: '#d97706', fontWeight: 600 }}>Unmapped in STARS</span>
                                                    )}
                                                    {deliveryForm.courierEmployeeId && !isCourierUnmapped && (() => {
                                                        const courierId = deliveryForm.courierEmployeeId.trim().toLowerCase();
                                                        const emp = eligibleEmployees.find(e =>
                                                            e.accountId.toLowerCase() === courierId ||
                                                            (e.employeeNumber && e.employeeNumber.toLowerCase() === courierId)
                                                        );
                                                        const driverDisplay = formatDriverDisplayShared(
                                                            (deliveryForm as any).courierFullName || emp?.employeeName,
                                                            deliveryForm.courierEmployeeId,
                                                            undefined,
                                                            { layout: 'id-first' }
                                                        );
                                                        return (
                                                            <span style={{ fontSize: 10, color: '#0369a1', fontWeight: 600 }} data-testid="dms-paired-driver-label">
                                                                {driverDisplay.displayText}
                                                            </span>
                                                        );
                                                    })()}
                                                </div>
                                                <input
                                                    value={deliveryForm.courierEmployeeId}
                                                    onChange={e => {
                                                        const val = e.target.value;
                                                        const matched = eligibleEmployees.find(emp =>
                                                            emp.accountId.toLowerCase() === val.trim().toLowerCase() ||
                                                            (emp as any).employeeNumber?.toLowerCase() === val.trim().toLowerCase()
                                                        );
                                                        setDeliveryForm(prev => {
                                                            const next = { ...prev, courierEmployeeId: val };
                                                            if (matched && !prev.courierFullName) {
                                                                next.courierFullName = matched.employeeName;
                                                            }
                                                            return next;
                                                        });
                                                        if (matched) {
                                                            setForm(prev => ({ ...prev, assignedTo: matched.accountId }));
                                                            setErrors(prev => ({ ...prev, assignedTo: '' }));
                                                        }
                                                    }}
                                                    placeholder="e.g. DRV-001"
                                                    style={{ fontSize: 12 }}
                                                    data-testid="pre-delivery-courier-id-input"
                                                />
                                            </div>
                                            <div className="field" style={{ margin: 0 }}>
                                                <label style={{ fontSize: 11 }}>Courier Name (Optional)</label>
                                                <input
                                                    value={(deliveryForm as any).courierFullName || ''}
                                                    onChange={e => setDeliveryForm(prev => ({ ...prev, courierFullName: e.target.value }))}
                                                    placeholder="e.g. Ricardo Bautista"
                                                    style={{ fontSize: 12 }}
                                                    data-testid="pre-delivery-courier-name-input"
                                                />
                                            </div>
                                        </div>
                                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
                                            <div className="field" style={{ margin: 0 }}>
                                                <label style={{ fontSize: 11 }}>Item Count</label>
                                                <input
                                                    type="number"
                                                    min="1"
                                                    value={(deliveryForm as any).itemCount ?? ''}
                                                    onChange={e => setDeliveryForm(prev => ({ ...prev, itemCount: e.target.value ? parseInt(e.target.value, 10) : undefined } as any))}
                                                    placeholder="e.g. 3"
                                                    style={{ fontSize: 12 }}
                                                    data-testid="delivery-form-item-count"
                                                />
                                            </div>
                                            <div className="field" style={{ margin: 0 }}>
                                                <label style={{ fontSize: 11 }}>Weight</label>
                                                <input
                                                    value={(deliveryForm as any).weight || ''}
                                                    onChange={e => setDeliveryForm(prev => ({ ...prev, weight: e.target.value } as any))}
                                                    placeholder="e.g. 2.5 kg"
                                                    style={{ fontSize: 12 }}
                                                    data-testid="delivery-form-weight"
                                                />
                                            </div>
                                            <div className="field" style={{ margin: 0 }}>
                                                <label style={{ fontSize: 11 }}>Package Type</label>
                                                <input
                                                    value={(deliveryForm as any).packageType || ''}
                                                    onChange={e => setDeliveryForm(prev => ({ ...prev, packageType: e.target.value } as any))}
                                                    placeholder="e.g. Box, Parcel"
                                                    style={{ fontSize: 12 }}
                                                    data-testid="delivery-form-package-type"
                                                />
                                            </div>
                                            <div className="field" style={{ margin: 0 }}>
                                                <label style={{ fontSize: 11 }}>Task Type</label>
                                                <input
                                                    value={(deliveryForm as any).taskType || ''}
                                                    onChange={e => setDeliveryForm(prev => ({ ...prev, taskType: e.target.value } as any))}
                                                    placeholder="e.g. Standard Delivery"
                                                    style={{ fontSize: 12 }}
                                                    data-testid="delivery-form-task-type"
                                                />
                                            </div>
                                        </div>
                                        <div className="field" style={{ margin: 0 }}>
                                            <label style={{ fontSize: 11 }}>Special Instructions (Optional notes for DMS)</label>
                                            <input
                                                value={deliveryForm.specialInstructions}
                                                onChange={e => setDeliveryForm(prev => ({ ...prev, specialInstructions: e.target.value }))}
                                                placeholder="e.g. Fragile documents, call recipient upon arrival"
                                                style={{ fontSize: 12 }}
                                            />
                                        </div>
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                </div>

                {formError && (
                    <div className="form-api-error" style={{ marginBottom: 8 }}>
                        <AlertCircle size={14} /><span>{formError}</span>
                    </div>
                )}

                <div className="modal-actions">
                    <div style={{ display: 'flex', gap: 8, flex: 1 }}>
                        {mode === 'edit' && onDelete && (
                            <button className="btn btn-danger" onClick={() => onDelete()} disabled={isBusy}>
                                <Trash2 size={13} /> Delete Task
                            </button>
                        )}
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                        <button className="btn" onClick={onClose} disabled={isBusy}>Cancel</button>
                        <button className="btn btn-primary" onClick={handleSave} disabled={isBusy}>
                            {isBusy
                                ? <><Loader2 size={13} className="spin" /> Saving…</>
                                : <><Save size={13} /> Save Changes</>}
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
};

// --- Modal: View Task ---------------------------------------------------------

interface ViewModalProps {
    task: Task;
    onEdit: () => void;
    onReopen: () => void;
    onStatusChange: (taskId: string, newStatus: TaskStatus) => void;
    onAdminOverride: (taskId: string) => void;
    onClose: () => void;
    onViewMore?: () => void;
    onReview?: () => void;
}

const ViewModal: React.FC<ViewModalProps> = ({ task, onEdit, onReopen, onStatusChange, onAdminOverride, onClose, onViewMore, onReview }) => {
    const nextStatus = (FSM_TRANSITIONS[task.taskStatus]?.[0] ?? '') as TaskStatus;
    const canTransition = !!nextStatus;
    const statusLabel: Record<string, string> = {
        'Draft': 'Assign Task',
        'Assigned': 'Mark In Progress',
        'In Progress': 'Mark Done',
        'Done': 'Approve & Complete',
        'Pending Admin Review': 'Review & Complete',
    };

    return (
        <div className="modal-overlay" onClick={onClose}>
            <div className="modal-card view-modal-card" onClick={e => e.stopPropagation()}>
                {/* Header */}
                <div className="view-modal-header">
                    <div>
                        <h3 className="view-modal-title">{task.taskTitle} {task.isConfidential && <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--status-failed)', background: 'rgba(238,93,80,0.08)', padding: '2px 8px', borderRadius: 4, verticalAlign: 'middle', marginLeft: 8 }}>CONFIDENTIAL</span>}</h3>
                        <p className="view-modal-subtitle">Created by: {task.createdByEmployee}</p>
                    </div>
                </div>

                {/* Meta row */}
                <div className="view-modal-meta">
                    <div className="view-modal-meta-item">
                        <span className="view-modal-label">Due Date</span>
                        <span className="view-modal-meta-value">{task.dueAt ? formatDeadlineWithRemaining(task.dueAt, { isEffectivelyOverdue: od, isCompleted: task.taskStatus === 'Completed' || task.taskStatus === 'Done' }) : '—'}</span>
                    </div>
                    <div className="view-modal-meta-item">
                        <span className="view-modal-label">Priority</span>
                        <PrioBadge p={task.priority} />
                    </div>
                    <div className="view-modal-meta-item">
                        <span className="view-modal-label">Status</span>
                        <StatusBadge status={task.taskStatus} />
                    </div>
                </div>

                {/* Description */}
                <div className="view-modal-section">
                    <label className="view-modal-label">Description</label>
                    <div className="view-modal-desc-box">
                        {task.taskDescription || ''}
                    </div>
                </div>

                {/* Assigned To */}
                <div className="view-modal-section">
                    <label className="view-modal-label">Assigned To:</label>
                    <div className="view-modal-assignee-box">
                        {task.assignees && task.assignees.length > 0 ? (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, width: '100%' }}>
                                {task.assignees.map((a, i) => {
                                    const pct = a.completionPercentage ?? 0;
                                    return (
                                        <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                            <span className="view-modal-assignee-name" style={{ flex: 1, fontWeight: 600 }}>
                                                {a.fullName || 'Unassigned'}
                                            </span>
                                            <span
                                                title="Completion percentage set by the employee"
                                                style={{
                                                    fontSize: 10,
                                                    fontWeight: 700,
                                                    padding: '1px 7px',
                                                    borderRadius: 4,
                                                    background: pct >= 100
                                                        ? 'rgba(5,150,105,0.12)'
                                                        : pct >= 50
                                                            ? 'rgba(0,169,157,0.12)'
                                                            : 'rgba(148,163,184,0.15)',
                                                    color: pct >= 100 ? '#059669' : pct >= 50 ? '#00A99D' : 'var(--text-secondary)',
                                                    whiteSpace: 'nowrap',
                                                }}
                                            >
                                                {pct}%
                                            </span>
                                        </div>
                                    );
                                })}
                            </div>
                        ) : (
                            task.assignedEmployee || 'Unassigned'
                        )}
                    </div>
                </div>

                {/* Remarks if any */}
                {task.taskRemarks && (
                    <div className="view-modal-section">
                        <label className="view-modal-label">Remarks</label>
                        <div className="view-modal-desc-box">{task.taskRemarks}</div>
                    </div>
                )}

                {/* Actions */}
                <div className="view-modal-actions">
                    {canTransition && task.taskStatus !== 'Pending Admin Review' && (
                        <button className="btn btn-primary" onClick={() => onStatusChange(task.taskId, nextStatus)}
                            title={`Transition to ${nextStatus}`}>
                            {statusLabel[task.taskStatus] ?? `Move to ${nextStatus}`}
                        </button>
                    )}
                    {task.taskStatus === 'Pending Admin Review' && (
                        <button className="btn btn-primary" onClick={onReview}
                            title="Review task submission">
                            <Eye size={13} /> Review Task
                        </button>
                    )}
                    {task.taskStatus === 'Completed' && (
                        <button className="btn btn-primary" onClick={() => onAdminOverride(task.taskId)}
                            title="Admin override for completed task">
                            <RotateCcw size={13} /> Admin Override
                        </button>
                    )}
                    <button className="btn btn-primary" onClick={onViewMore}>
                        View More
                    </button>
                    {task.taskStatus !== 'Completed' && (
                        <button className="btn btn-primary" onClick={onEdit}>
                            <Pencil size={13} /> Edit Task
                        </button>
                    )}
                    <button className="btn" onClick={onClose}>Close</button>
                </div>
            </div>
        </div>
    );
};

// --- Admin Override Modal ------------------------------------------------------
const OVERRIDE_TARGETS = ['Assigned', 'In Progress', 'Done'];

interface AdminOverrideModalProps {
    task: Task;
    onSubmit: (reason: string, remarks: string, requestedStatus: string) => void;
    onClose: () => void;
}

const AdminOverrideModal: React.FC<AdminOverrideModalProps> = ({ task, onSubmit, onClose }) => {
    const [requestedStatus, setRequestedStatus] = useState('In Progress');
    const [reason, setReason] = useState('');
    const [remarks, setRemarks] = useState('');
    const [confirmed, setConfirmed] = useState(false);
    const [errors, setErrors] = useState<{ reason?: string; remarks?: string; confirmed?: string; requestedStatus?: string }>({});

    const handleSubmit = () => {
        const e: typeof errors = {};
        if (!requestedStatus) e.requestedStatus = 'Target status is required.';
        if (!reason.trim()) e.reason = 'Override reason is required.';
        else if (reason.length > 500) e.reason = 'Override reason must not exceed 500 characters.';
        if (!remarks.trim()) e.remarks = 'Admin remarks are required.';
        else if (remarks.length > 500) e.remarks = 'Admin remarks must not exceed 500 characters.';
        if (!confirmed) e.confirmed = 'You must confirm this override.';
        setErrors(e);
        if (Object.keys(e).length === 0) onSubmit(reason.trim(), remarks.trim(), requestedStatus);
    };

    return (
        <FormModal isOpen onClose={onClose} title="Admin Override" subtitle={`Modifying completed task: ${task.taskTitle}`} size="sm" confirmOnCancel={true}
            footer={
                <>
                    <button className="btn" onClick={onClose}>Cancel</button>
                    <button className="btn btn-primary" onClick={handleSubmit}
                        style={{ background: 'var(--status-failed)', borderColor: 'var(--status-failed)' }}>
                        <Shield size={14} /> Submit Override
                    </button>
                </>
            }
        >
            <div className="view-modal-meta" style={{ marginBottom: 16 }}>
                <div className="view-modal-meta-item">
                    <span className="view-modal-label">Task ID</span>
                    <span className="view-modal-meta-value" style={{ fontSize: 12 }}>{task.taskId}</span>
                </div>
                <div className="view-modal-meta-item">
                    <span className="view-modal-label">Current Status</span>
                    <StatusBadge status={task.taskStatus} />
                </div>
                <div className="view-modal-meta-item">
                    <span className="view-modal-label">Priority</span>
                    <PrioBadge p={task.priority} />
                </div>
            </div>

            <div className="field">
                <label>Requested Status *</label>
                <select value={requestedStatus} onChange={e => setRequestedStatus(e.target.value)}
                    className={errors.requestedStatus ? 'report-input report-input-error' : 'report-input'}>
                    {OVERRIDE_TARGETS.map(s => (<option key={s} value={s}>{formatStatus(s)}</option>))}
                </select>
                {errors.requestedStatus && <span className="report-field-error">{errors.requestedStatus}</span>}
            </div>

            <div className="field">
                <label>Override Reason *</label>
                <textarea className={errors.reason ? 'report-input report-input-error' : 'report-input'}
                    rows={3} maxLength={500} value={reason}
                    onChange={e => { setReason(e.target.value); setErrors(p => ({ ...p, reason: '' })); }}
                    placeholder="Explain why this completed task needs modification..." />
                {errors.reason && <span className="report-field-error">{errors.reason}</span>}
                <span style={{ fontSize: 11, marginTop: 3, display: 'block', textAlign: 'right', color: reason.length > 450 ? (reason.length >= 500 ? 'var(--status-failed)' : '#c05c00') : 'var(--text-secondary)' }}>
                    {reason.length}/500
                </span>
            </div>

            <div className="field">
                <label>Admin Remarks *</label>
                <textarea className={errors.remarks ? 'report-input report-input-error' : 'report-input'}
                    rows={3} maxLength={500} value={remarks}
                    onChange={e => { setRemarks(e.target.value); setErrors(p => ({ ...p, remarks: '' })); }}
                    placeholder="Additional notes for the audit log..." />
                {errors.remarks && <span className="report-field-error">{errors.remarks}</span>}
                <span style={{ fontSize: 11, marginTop: 3, display: 'block', textAlign: 'right', color: remarks.length > 450 ? (remarks.length >= 500 ? 'var(--status-failed)' : '#c05c00') : 'var(--text-secondary)' }}>
                    {remarks.length}/500
                </span>
            </div>

            <div className="field" style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                <input type="checkbox" id="override-confirm" checked={confirmed}
                    onChange={e => { setConfirmed(e.target.checked); setErrors(p => ({ ...p, confirmed: '' })); }}
                    style={{ marginTop: 3 }} />
                <label htmlFor="override-confirm" style={{ fontSize: 13, fontWeight: 500, margin: 0, textTransform: 'none', letterSpacing: 0, color: 'var(--text-primary)' }}>
                    I confirm this admin override. I understand this action will be recorded in the Audit Log and the task will be reopened for modification.
                </label>
            </div>
            {errors.confirmed && <span className="report-field-error">{errors.confirmed}</span>}
        </FormModal>
    );
};

// --- Task Review Modal (Approve & Close / Return for Rework) ------------------
interface TaskReviewModalProps {
    task: Task;
    onSubmit: (taskId: string, adminDecision: 'Approve & Close' | 'Return for Rework', reviewerRemarks: string) => Promise<void>;
    onClose: () => void;
}

const TaskReviewModal: React.FC<TaskReviewModalProps> = ({ task, onSubmit, onClose }) => {
    const [decision, setDecision] = useState<'Approve & Close' | 'Return for Rework' | ''>('');
    const [remarks, setRemarks] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState('');

    const handleSubmit = async () => {
        if (!decision) { setError('Please select an admin decision.'); return; }
        if (decision === 'Return for Rework' && !remarks.trim()) {
            setError('Reviewer Remarks are required when returning a task for rework.');
            return;
        }
        setError('');
        setSubmitting(true);
        try {
            await onSubmit(task.taskId, decision, remarks.trim());
            onClose();
        } catch (err: any) {
            setError(err.message ?? 'Failed to submit review decision.');
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <FormModal isOpen onClose={onClose} title="Review Task Submission" subtitle={`Reviewing: ${task.taskTitle}`} size="md" confirmOnCancel={true}
            footer={
                <>
                    <button className="btn" onClick={onClose} disabled={submitting}>Cancel</button>
                    <button className="btn btn-primary" onClick={handleSubmit} disabled={submitting || !decision}>
                        {submitting
                            ? <><Loader2 size={13} className="spin" /> Submitting…</>
                            : <><Shield size={13} /> Submit Review Decision</>
                        }
                    </button>
                </>
            }
        >
            <div className="view-modal-meta" style={{ marginBottom: 16 }}>
                <div className="view-modal-meta-item">
                    <span className="view-modal-label">Task ID</span>
                    <span className="view-modal-meta-value" style={{ fontSize: 12 }}>{task.taskId}</span>
                </div>
                <div className="view-modal-meta-item">
                    <span className="view-modal-label">Assigned To</span>
                    <span className="view-modal-meta-value">{task.assignedEmployee}</span>
                </div>
                <div className="view-modal-meta-item">
                    <span className="view-modal-label">Priority</span>
                    <PrioBadge p={task.priority} />
                </div>
            </div>

            {task.taskRemarks && (
                <div className="field">
                    <label>Employee Notes</label>
                    <div style={{ padding: '10px 12px', background: 'var(--bg-main)', borderRadius: 8, fontSize: 13, lineHeight: 1.5, color: 'var(--text-primary)' }}>
                        {task.taskRemarks}
                    </div>
                </div>
            )}

            <div className="field">
                <label>Admin Decision <span style={{ color: 'var(--status-failed)' }}>*</span></label>
                <select className="report-select" value={decision}
                    onChange={e => { setDecision(e.target.value as 'Approve & Close' | 'Return for Rework'); setError(''); }}>
                    <option value="">Select decision</option>
                    <option value="Approve & Close">Approve & Close</option>
                    <option value="Return for Rework">Return for Rework</option>
                </select>
            </div>

            <div className="field">
                <label>
                    Reviewer Remarks
                    {decision === 'Return for Rework' && <span style={{ color: 'var(--status-failed)' }}> * (Required for rework)</span>}
                </label>
                <textarea className={remarks.length > 500 ? 'report-input report-input-error' : 'report-input'}
                    rows={4} maxLength={500} value={remarks}
                    onChange={e => { setRemarks(e.target.value); setError(''); }}
                    placeholder={decision === 'Return for Rework' ? 'Provide specific instructions on what needs to be improved...' : 'Optional closing remarks...'}
                    disabled={!decision} />
                <span style={{ fontSize: 11, marginTop: 3, display: 'block', textAlign: 'right', color: remarks.length > 450 ? (remarks.length >= 500 ? 'var(--status-failed)' : '#c05c00') : 'var(--text-secondary)' }}>
                    {remarks.length}/500
                </span>
            </div>

            {error && <div className="form-api-error" style={{ marginBottom: 10 }}><AlertCircle size={14} /><span>{error}</span></div>}
        </FormModal>
    );
};

// --- Dashboard Tab ------------------------------------------------------------

const isLocalMockCoordinatorDashboardEnabled = (): boolean =>
    Boolean(
        import.meta.env.DEV &&
        import.meta.env.MODE !== 'test' &&
        import.meta.env.VITE_LOCAL_MOCK_COORDINATOR_DASHBOARD === 'true'
    );

const getLocalMockCoordinatorDashboard = () => {
    if (!isLocalMockCoordinatorDashboardEnabled()) return null;
    const mods = (import.meta as any).glob('./coordinatorDashboardLocalMockData.ts', { eager: true }) as Record<string, any>;
    return mods['./coordinatorDashboardLocalMockData.ts'] ?? null;
};

const DashboardTab: React.FC<{
    dashboardData: DashboardResponse | null;
    dashboardEmployees: EmployeeFilterOption[];
    dashboardDepartments: DepartmentFilterOption[];
    dashboardLoading: boolean;
    dashboardError: string | null;
    filters: { dateStart: string; dateEnd: string; employeeId: string; departmentId: string; taskStatus: string; assignmentScope: string };
    onFilterChange: (filters: { dateStart: string; dateEnd: string; employeeId: string; departmentId: string; taskStatus: string; assignmentScope: string }) => void;
    onClearFilters: () => void;
    onNewTask: () => void;
    onRefresh?: () => void;
    isCoordinator?: boolean;
    tasks?: any[];
    onViewTask?: (task: any) => void;
    onCreateTaskForEndorsement?: (item: FomsEndorsementItem) => void;
    onNavigateToCreateTask?: (ctx: TaskCreationIntegrationContext) => void;
    onOpenTask?: (taskId: string) => void;
}> = ({ dashboardData, dashboardEmployees, dashboardDepartments, dashboardLoading, dashboardError, filters, onFilterChange, onClearFilters, onNewTask, onRefresh, isCoordinator = false, tasks, onViewTask, onCreateTaskForEndorsement, onNavigateToCreateTask, onOpenTask }) => {
    // Local filters for Workload Summary only — does NOT trigger full dashboard re-fetch
    const [wlFilters, setWlFilters] = useState({ employeeId: '', departmentId: '', assignmentScope: '', taskStatus: '', dateStart: '', dateEnd: '' });
    const [dashboardMetricsMode, setDashboardMetricsMode] = useState<'workload' | 'foms'>('workload');
    const [dashboardViewMode, setDashboardViewMode] = useState<'overview' | 'tables'>('overview');
    const hasAnyFilter = wlFilters.employeeId || wlFilters.departmentId || wlFilters.assignmentScope || wlFilters.taskStatus || wlFilters.dateStart || wlFilters.dateEnd;
    const td = dashboardData;
    const localMock = isCoordinator ? getLocalMockCoordinatorDashboard() : null;
    const usingLocalMock = Boolean(localMock?.LOCAL_MOCK_COORDINATOR_DASHBOARD_DATA);

    // ── Workload Summary filters ─────────────────────────────────────────────
    // The card's filters (department, scope, status, date range) are applied
    // server-side via /api/Dashboard/metrics so the employee workload reflects
    // the selected criteria. "Overdue" is not a task status, so it is applied
    // client-side to the fetched rows (overdueTaskCount > 0).
    const [filteredWorkloadData, setFilteredWorkloadData] = useState<any[] | null>(null);
    const [wlLoading, setWlLoading] = useState(false);

    useEffect(() => {
        if (!hasAnyFilter) {
            setFilteredWorkloadData(null);
            setWlLoading(false);
            return;
        }

        if (usingLocalMock) {
            let rows = [...(td?.employeeWorkload ?? [])];
            if (wlFilters.employeeId) {
                rows = rows.filter(w => w.employeeId === wlFilters.employeeId);
            }
            if (wlFilters.departmentId) {
                const deptName = dashboardDepartments.find(dd => dd.departmentId === wlFilters.departmentId)?.departmentName;
                if (deptName) rows = rows.filter(w => (w.department ?? '') === deptName);
            }
            if (wlFilters.taskStatus === 'Overdue') {
                rows = rows.filter(w => (w.overdueTaskCount ?? 0) > 0);
            }
            setFilteredWorkloadData(rows);
            setWlLoading(false);
            return;
        }

        let cancelled = false;
        setWlLoading(true);
        const params: Record<string, string> = {};
        if (wlFilters.employeeId) params.employeeId = wlFilters.employeeId;
        if (wlFilters.assignmentScope !== '') params.assignmentScope = wlFilters.assignmentScope;
        if (wlFilters.dateStart) params.dateRangeStart = new Date(`${wlFilters.dateStart}T00:00:00`).toISOString();
        if (wlFilters.dateEnd) params.dateRangeEnd = new Date(`${wlFilters.dateEnd}T23:59:59`).toISOString();
        // The Workload Summary card can show any department (e.g. "Last Mile")
        // even though a Coordinator's summary metrics are department-scoped.
        // The department filter is applied below on the employee's department.
        params.includeAllDepartments = 'true';
        if (wlFilters.taskStatus && wlFilters.taskStatus !== 'Overdue') {
            const statusMap: Record<string, string> = {
                Assigned: '0', 'In Progress': '1', 'Pending Admin Review': '2', Completed: '3',
            };
            const statusNum = statusMap[wlFilters.taskStatus];
            if (statusNum !== undefined) params.status = statusNum;
        }

        (async () => {
            try {
                const res = await axios.get(`/api/Dashboard/metrics?${new URLSearchParams(params).toString()}`, { timeout: 6000 });
                const d = res.data?.data;
                let rows: any[] = d?.employeeWorkload ?? [];
                if (wlFilters.taskStatus === 'Overdue') {
                    rows = rows.filter(w => (w.overdueTaskCount ?? 0) > 0);
                }
                // Department filter matches the EMPLOYEE's department (not the
                // tasks' assigned department), so e.g. "Last Mile" shows its own
                // employees' workload.
                if (wlFilters.departmentId) {
                    const deptName = dashboardDepartments.find(dd => dd.departmentId === wlFilters.departmentId)?.departmentName;
                    if (deptName) rows = rows.filter(w => (w.department ?? '') === deptName);
                }
                if (!cancelled) setFilteredWorkloadData(rows);
            } catch {
                if (!cancelled) setFilteredWorkloadData([]);
            } finally {
                if (!cancelled) setWlLoading(false);
            }
        })();

        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [wlFilters]);

    const totalActive = td?.totalActiveTasks ?? 0;
    const notStarted = td?.notStartedCount ?? 0;
    const inProgress = td?.inProgressCount ?? 0;
    const pendingReview = td?.donePendingReviewCount ?? 0;
    const onHold = td?.onHoldCount ?? 0;
    const completedToday = td?.completedTodayCount ?? 0;
    const overdue = td?.overdueTaskCount ?? 0;
    const total = notStarted + inProgress + pendingReview + onHold + completedToday;
    const workloads = td?.employeeWorkload ?? [];
    const teamWorkloads = td?.teamWorkload ?? [];
    const deptWorkloads = td?.departmentWorkload ?? [];
    const filteredWorkloads = filteredWorkloadData ?? workloads;
    const avgPerEmployee = workloads.length > 0 ? (total / workloads.length).toFixed(1) : '0';
    const lastUpdated = new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

    const statusChartData = [
        { name: 'Not Started', value: notStarted, color: 'var(--text-secondary)' },
        { name: 'In Progress', value: inProgress, color: 'var(--status-pending)' },
        { name: 'Pending Review', value: pendingReview, color: 'var(--primary)' },
        { name: 'Completed Today', value: completedToday, color: 'var(--status-active)' },
        { name: 'Overdue', value: overdue, color: 'var(--status-failed)' },
    ].filter(d => d.value > 0);

    const workloadChartData = workloads.map(w => ({
        name: (w.employeeName || w.employeeNumber || 'Employee').split(' ')[0],
        Active: w.activeTaskCount ?? 0,
        Overdue: w.overdueTaskCount ?? 0,
    }));

    const donutColors = statusChartData.map(d => d.color);
    const completionPct = total > 0 ? Math.round((completedToday / total) * 100) : 0;
    const effectiveRecentTasks = (tasks && tasks.length > 0)
        ? tasks
        : (usingLocalMock && Array.isArray(localMock?.LOCAL_MOCK_RECENT_TASKS) ? localMock.LOCAL_MOCK_RECENT_TASKS : []);

    return (
        <div className="dashboard-content" style={{ gap: 14, paddingTop: 14 }}>
            {dashboardLoading ? (
                <EmptyState icon={<Loader2 size={24} className="spin" />} title="Loading workload data..." />
            ) : (
                <>
                    {/* ── Sub-Nav: Operations vs FOMS Financial Metrics View + Actions ── */}
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
                        <SubTabNav
                            className="dashboard-metrics-subtab-nav"
                            tabs={[
                                { key: 'workload', label: 'Operations & Workload Overview' },
                                { key: 'foms', label: 'FOMS Client Financial Status & Invoices' },
                            ]}
                            activeTab={dashboardMetricsMode}
                            onTabChange={key => setDashboardMetricsMode(key as 'workload' | 'foms')}
                        />
                        <div className="coord-dash-actions-group">
                            {onRefresh && (
                                <button
                                    type="button"
                                    className="coord-dash-refresh-btn"
                                    onClick={onRefresh}
                                    title="Refresh dashboard metrics"
                                >
                                    <RefreshCw size={13} /> Refresh
                                </button>
                            )}
                            <button className="btn btn-primary" onClick={onNewTask} style={{ display: 'flex', alignItems: 'center', gap: 6, height: 36, padding: '0 16px', borderRadius: 9, fontSize: 13, whiteSpace: 'nowrap', background: 'var(--teal, #00A99D)', borderColor: 'var(--teal, #00A99D)', color: '#fff' }}>
                                <Plus size={14} /> New Task
                            </button>
                        </div>
                    </div>

                    {dashboardMetricsMode === 'foms' ? (
                        <FomsFinancialMetricsView
                            embedded={true}
                            onCreateTaskForEndorsement={onCreateTaskForEndorsement}
                            onNavigateToCreateTask={onNavigateToCreateTask}
                            onViewClientTasks={() => {
                                onNewTask ? onNewTask() : null;
                            }}
                            onOpenTask={onOpenTask}
                        />
                    ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                            {td ? (
                                <div className="coordinator-stats-row-6 stats-row-6" style={{ marginBottom: 0 }}>
                                    <StatusCard icon={<ClipboardList size={20} strokeWidth={2.3} />} variant="teal" label="TOTAL TASKS" value={total} subtext={`${total} task${total !== 1 ? 's' : ''}`} />
                                    <StatusCard icon={<Loader2 size={20} strokeWidth={2.3} />} variant="warning" label="ACTIVE / IN PROGRESS" value={totalActive} subtext={inProgress > 0 ? `${inProgress} in progress` : 'None in progress'} />
                                    <StatusCard icon={<Eye size={20} strokeWidth={2.3} />} variant="info" label="PENDING REVIEW" value={pendingReview} subtext={pendingReview > 0 ? 'Awaiting review' : 'All reviewed'} />
                                    <StatusCard icon={<CheckCircle2 size={20} strokeWidth={2.3} />} variant="success" label="COMPLETED TODAY" value={completedToday} subtext={completedToday > 0 ? `Out of ${total} total` : 'No completions yet'} />
                                    <StatusCard icon={<Clock size={20} strokeWidth={2.3} />} variant="new" label="ON HOLD" value={onHold} subtext={onHold > 0 ? `${onHold} paused` : 'None on hold'} />
                                    <StatusCard icon={<AlertCircle size={20} strokeWidth={2.3} />} variant="danger" label="OVERDUE" value={overdue} subtext={overdue > 0 ? `${overdue} past deadline` : 'No overdue tasks'} />
                                </div>
                            ) : (
                                <div className="coordinator-stats-row-6 stats-row-6" style={{ marginBottom: 0 }}>
                                    <StatusCard icon={<ClipboardList size={20} strokeWidth={2.3} />} variant="teal" label="TOTAL TASKS" value={0} subtext="No data" />
                                    <StatusCard icon={<Loader2 size={20} strokeWidth={2.3} />} variant="warning" label="ACTIVE / IN PROGRESS" value={0} subtext="No data" />
                                    <StatusCard icon={<Eye size={20} strokeWidth={2.3} />} variant="info" label="PENDING REVIEW" value={0} subtext="No data" />
                                    <StatusCard icon={<CheckCircle2 size={20} strokeWidth={2.3} />} variant="success" label="COMPLETED TODAY" value={0} subtext="No data" />
                                    <StatusCard icon={<Clock size={20} strokeWidth={2.3} />} variant="new" label="ON HOLD" value={0} subtext="No data" />
                                    <StatusCard icon={<AlertCircle size={20} strokeWidth={2.3} />} variant="danger" label="OVERDUE" value={0} subtext="No data" />
                                </div>
                            )}

                            {/* View Options Toggle: Overview & Visuals vs Data Tables View */}
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
                                <div className="view-toggle-group">
                                    <button
                                        type="button"
                                        onClick={() => setDashboardViewMode('overview')}
                                        className={`view-toggle-btn ${dashboardViewMode === 'overview' ? 'active' : ''}`}
                                    >
                                        <LayoutDashboard size={14} /> Overview & Visuals
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setDashboardViewMode('tables')}
                                        className={`view-toggle-btn ${dashboardViewMode === 'tables' ? 'active' : ''}`}
                                    >
                                        <ClipboardList size={14} /> Data Tables View
                                    </button>
                                </div>
                            </div>

                            {dashboardViewMode === 'overview' ? (
                                <>
                                        <div className="card coord-dash-completion-card">
                                            <div style={{ position: 'relative', width: 88, height: 88, flexShrink: 0 }}>
                                                <svg viewBox="0 0 88 88" style={{ transform: 'rotate(-90deg)' }}>
                                                    <circle cx="44" cy="44" r="37" fill="none" stroke="var(--border)" strokeWidth="7" />
                                                    <circle cx="44" cy="44" r="37" fill="none" stroke={total > 0 ? 'var(--status-active)' : 'var(--border)'} strokeWidth="7"
                                                        strokeDasharray={`${2 * Math.PI * 37}`}
                                                        strokeDashoffset={`${2 * Math.PI * 37 * (1 - completionPct / 100)}`}
                                                        strokeLinecap="round"
                                                        style={{ transition: 'stroke-dashoffset 0.6s ease' }} />
                                                </svg>
                                                <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
                                                    <span style={{ fontSize: 19, fontWeight: 800, color: 'var(--text-primary)' }}>{completionPct}%</span>
                                                    <span style={{ fontSize: 9.5, color: 'var(--text-muted)', fontWeight: 600 }}>done</span>
                                                </div>
                                            </div>
                                            <div className="coord-dash-completion-body">
                                                <div className="coord-dash-completion-top">
                                                    <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-secondary)', letterSpacing: '0.5px' }}>TODAY'S COMPLETION RATE</span>
                                                    <span className={`coord-dash-status-pill ${overdue > 0 ? 'coord-dash-status-pill--alert' : completionPct >= 50 ? 'coord-dash-status-pill--good' : 'coord-dash-status-pill--warn'}`}>
                                                        {overdue > 0 ? `${overdue} Overdue` : completionPct >= 50 ? 'On Track' : 'In Progress'}
                                                    </span>
                                                </div>
                                                <p style={{ fontSize: 14, color: 'var(--text-primary)', margin: '6px 0 0', fontWeight: 600 }}>
                                                    {completedToday} of {total} tasks completed today
                                                </p>
                                                <div className="coord-dash-mini-pills">
                                                    <span className="coord-dash-mini-pill">
                                                        <Eye size={11} /> {pendingReview} pending review
                                                    </span>
                                                    <span className="coord-dash-mini-pill">
                                                        <Clock size={11} /> {onHold} on hold
                                                    </span>
                                                </div>
                                            </div>
                                        </div>

                                    <div className="coord-dash-grid-2">
                                        <div className="card">
                                            <div className="card-header-layout" style={{ margin: 0, marginBottom: 12 }}>
                                                <h3>Employee Workload Distribution</h3>
                                                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{workloads.length} employees</span>
                                            </div>
                                            {workloadChartData.length === 0 ? (
                                                <EmptyState title="No workload data available." />
                                            ) : (
                                                <ResponsiveContainer width="100%" height={Math.min(320, Math.max(220, workloads.length * 34))}>
                                                    <BarChart data={workloadChartData} margin={{ left: -12, right: 10, top: 4, bottom: 0 }} barCategoryGap="24%">
                                                        <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                                                        <XAxis dataKey="name" tick={{ fontSize: 11, fill: 'var(--text-secondary)' }} axisLine={false} tickLine={false} />
                                                        <YAxis tick={{ fontSize: 11, fill: 'var(--text-secondary)' }} axisLine={false} tickLine={false} allowDecimals={false} />
                                                        <Tooltip contentStyle={{ borderRadius: 8, border: 'none', boxShadow: '0 4px 16px rgba(0,0,0,0.12)', fontSize: 12 }} />
                                                        <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 11, paddingTop: 6 }} />
                                                        <Bar dataKey="Active" fill="var(--primary)" radius={[4, 4, 0, 0]} name="Active Tasks" />
                                                        <Bar dataKey="Overdue" fill="var(--status-failed)" radius={[4, 4, 0, 0]} name="Overdue" />
                                                    </BarChart>
                                                </ResponsiveContainer>
                                            )}
                                        </div>

                                        <div className="card">
                                            <div className="card-header-layout" style={{ margin: 0, marginBottom: 12 }}>
                                                <h3>Task Status Distribution</h3>
                                                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{total} total</span>
                                            </div>
                                            {statusChartData.length === 0 ? (
                                                <EmptyState title="No data to display." />
                                            ) : (
                                                <div className="coord-dash-donut-wrap">
                                                    <div className="coord-dash-donut-chart">
                                                        <ResponsiveContainer width="100%" height="100%">
                                                            <PieChart>
                                                                <Pie data={statusChartData} cx="50%" cy="50%" innerRadius={56} outerRadius={82} paddingAngle={2} dataKey="value" stroke="none">
                                                                    {statusChartData.map((_, idx) => (<Cell key={idx} fill={donutColors[idx]} />))}
                                                                </Pie>
                                                                <Tooltip contentStyle={{ borderRadius: 8, border: 'none', boxShadow: '0 4px 16px rgba(0,0,0,0.12)', fontSize: 12 }} />
                                                            </PieChart>
                                                        </ResponsiveContainer>
                                                        <div className="coord-dash-donut-center">
                                                            <span className="coord-dash-donut-total">{total}</span>
                                                            <span className="coord-dash-donut-sub">Tasks</span>
                                                        </div>
                                                    </div>
                                                    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 8 }}>
                                                        {statusChartData.map(d => {
                                                            const pctVal = Math.round(d.value / total * 100);
                                                            return (
                                                                <div key={d.name} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                                                    <span style={{ width: 9, height: 9, borderRadius: '50%', background: d.color, flexShrink: 0 }} />
                                                                    <div style={{ flex: 1, minWidth: 0 }}>
                                                                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                                                                            <span style={{ color: 'var(--text-primary)', fontWeight: 500 }}>{d.name}</span>
                                                                            <span style={{ fontWeight: 700, color: 'var(--text-secondary)' }}>{d.value} ({pctVal}%)</span>
                                                                        </div>
                                                                        <div style={{ height: 5, background: 'var(--border)', borderRadius: 3, marginTop: 3, overflow: 'hidden' }}>
                                                                            <div style={{ width: `${pctVal}%`, height: '100%', background: d.color, borderRadius: 3 }} />
                                                                        </div>
                                                                    </div>
                                                                </div>
                                                            );
                                                        })}
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    </div>

                                    <div className="coord-dash-grid-2">
                                        <div className="card">
                                            <div className="card-header-layout" style={{ margin: 0, marginBottom: 12 }}>
                                                <h3>Department Workload</h3>
                                                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{deptWorkloads.length} departments</span>
                                            </div>
                                            {deptWorkloads.length === 0 ? (
                                                <EmptyState title="No department workload data." />
                                            ) : (
                                                <div className="coord-dash-workload-list">
                                                    {deptWorkloads.map(d => {
                                                        const totalDept = d.totalActiveTasks + d.totalOverdueTasks;
                                                        const pct = totalDept > 0 ? Math.round((1 - d.totalOverdueTasks / totalDept) * 100) : 100;
                                                        const barColor = pct >= 80 ? 'var(--status-active)' : pct >= 50 ? 'var(--status-pending)' : 'var(--status-failed)';
                                                        return (
                                                            <div key={d.departmentId} className="coord-dash-workload-item">
                                                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                                                                    <span style={{ fontWeight: 600, fontSize: 13, color: 'var(--text-primary)' }}>{d.departmentName}</span>
                                                                    <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{d.employeeCount} employees</span>
                                                                </div>
                                                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12, marginBottom: 6 }}>
                                                                    <div style={{ display: 'flex', gap: 12 }}>
                                                                        <span style={{ color: 'var(--status-pending)', fontWeight: 600 }}>{d.totalActiveTasks} active</span>
                                                                        <span style={{ color: d.totalOverdueTasks > 0 ? 'var(--status-failed)' : 'var(--text-muted)', fontWeight: 600 }}>{d.totalOverdueTasks} overdue</span>
                                                                    </div>
                                                                    <span style={{ fontSize: 11, fontWeight: 700, color: barColor }}>{pct}% healthy</span>
                                                                </div>
                                                                <div style={{ height: 6, background: 'var(--border)', borderRadius: 3, overflow: 'hidden' }}>
                                                                    <div style={{ width: `${pct}%`, height: '100%', background: barColor, borderRadius: 3 }} />
                                                                </div>
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            )}
                                        </div>

                                        <div className="card">
                                            <div className="card-header-layout" style={{ margin: 0, marginBottom: 12 }}>
                                                <h3>Team Workload</h3>
                                                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{teamWorkloads.length} teams</span>
                                            </div>
                                            {teamWorkloads.length === 0 ? (
                                                <EmptyState title="No team workload data." />
                                            ) : (
                                                <div className="coord-dash-workload-list">
                                                    {teamWorkloads.map(tm => {
                                                        const totalTeam = tm.totalActiveTasks + tm.totalOverdueTasks;
                                                        const pct = totalTeam > 0 ? Math.round((1 - tm.totalOverdueTasks / totalTeam) * 100) : 100;
                                                        const barColor = pct >= 80 ? 'var(--status-active)' : pct >= 50 ? 'var(--status-pending)' : 'var(--status-failed)';
                                                        return (
                                                            <div key={tm.teamId} className="coord-dash-workload-item">
                                                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                                                                    <span style={{ fontWeight: 600, fontSize: 13, color: 'var(--text-primary)' }}>{tm.teamName}</span>
                                                                    <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{tm.memberCount} members</span>
                                                                </div>
                                                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12, marginBottom: 6 }}>
                                                                    <div style={{ display: 'flex', gap: 12 }}>
                                                                        <span style={{ color: 'var(--status-pending)', fontWeight: 600 }}>{tm.totalActiveTasks} active</span>
                                                                        <span style={{ color: tm.totalOverdueTasks > 0 ? 'var(--status-failed)' : 'var(--text-muted)', fontWeight: 600 }}>{tm.totalOverdueTasks} overdue</span>
                                                                    </div>
                                                                    <span style={{ fontSize: 11, fontWeight: 700, color: barColor }}>{pct}% healthy</span>
                                                                </div>
                                                                <div style={{ height: 6, background: 'var(--border)', borderRadius: 3, overflow: 'hidden' }}>
                                                                    <div style={{ width: `${pct}%`, height: '100%', background: barColor, borderRadius: 3 }} />
                                                                </div>
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                </>
                            ) : (
                                <div>
                                    <DataTable
                                        title={`Department Performance & Workload Matrix (${deptWorkloads.length} Departments)`}
                                        headers={['DEPARTMENT', 'STAFF COUNT', 'ACTIVE TASKS', 'OVERDUE TASKS', 'COMPLIANCE / HEALTH']}
                                        loading={false}
                                        emptyMessage="No department workload data available."
                                        totalRecords={deptWorkloads.length}
                                    >
                                        {deptWorkloads.map(d => {
                                            const totalDept = d.totalActiveTasks + d.totalOverdueTasks;
                                            const pct = totalDept > 0 ? Math.round((1 - d.totalOverdueTasks / totalDept) * 100) : 100;
                                            const barColor = pct >= 80 ? 'var(--status-active)' : pct >= 50 ? 'var(--status-pending)' : 'var(--status-failed)';
                                            return (
                                                <tr key={d.departmentId}>
                                                    <td style={{ fontWeight: 600 }}>{d.departmentName}</td>
                                                    <td style={{ textAlign: 'center', fontWeight: 600 }}>{d.employeeCount}</td>
                                                    <td style={{ textAlign: 'center', color: 'var(--status-pending)', fontWeight: 700 }}>{d.totalActiveTasks}</td>
                                                    <td style={{ textAlign: 'center', color: d.totalOverdueTasks > 0 ? 'var(--status-failed)' : 'var(--text-muted)', fontWeight: 700 }}>
                                                        {d.totalOverdueTasks}
                                                    </td>
                                                    <td>
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                                            <div style={{ flex: 1, maxWidth: 120, height: 6, background: 'var(--border)', borderRadius: 3, overflow: 'hidden' }}>
                                                                <div style={{ width: `${pct}%`, height: '100%', background: barColor, borderRadius: 3 }} />
                                                            </div>
                                                            <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)' }}>{pct}%</span>
                                                        </div>
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </DataTable>
                                </div>
                            )}

                            <DataTable
                                title="Workload Summary per Employee"
                                filterElements={
                                    <div className="dt-filter-row" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                        <select value={wlFilters.assignmentScope} style={{ height: 36, borderRadius: 'var(--r-sm, 8px)', border: '1px solid var(--border)', padding: '0 8px', fontSize: 12, background: 'var(--bg-card)', color: 'var(--text-primary)', fontFamily: 'inherit' }}
                                            onChange={e => setWlFilters(p => ({ ...p, assignmentScope: e.target.value }))}>
                                            <option value="">All Scopes</option>
                                            <option value="0">Single Employee</option>
                                            <option value="1">Team</option>
                                            <option value="2">Department</option>
                                        </select>
                                        <SearchableSelect
                                            value={wlFilters.employeeId}
                                            onChange={val => setWlFilters(p => ({ ...p, employeeId: val }))}
                                            options={dashboardEmployees.map(m => ({ value: m.employeeId, label: m.employeeName }))}
                                            placeholder="All Employees"
                                            searchPlaceholder="Search employees..."
                                            width={160}
                                        />
                                        <SearchableSelect
                                            value={wlFilters.departmentId}
                                            onChange={val => setWlFilters(p => ({ ...p, departmentId: val }))}
                                            options={dashboardDepartments.map(d => ({ value: d.departmentId, label: d.departmentName }))}
                                            placeholder="All Departments"
                                            searchPlaceholder="Search departments..."
                                            width={160}
                                        />
                                        <select value={wlFilters.taskStatus} style={{ height: 36, borderRadius: 'var(--r-sm, 8px)', border: '1px solid var(--border)', padding: '0 8px', fontSize: 12, background: 'var(--bg-card)', color: 'var(--text-primary)', fontFamily: 'inherit' }}
                                            onChange={e => setWlFilters(p => ({ ...p, taskStatus: e.target.value }))}>
                                            <option value="">All Statuses</option>
                                            <option value="Assigned">Assigned</option>
                                            <option value="In Progress">In Progress</option>
                                            <option value="Pending Admin Review">Pending Admin Review</option>
                                            <option value="Completed">Completed</option>
                                            <option value="Overdue">Overdue</option>
                                        </select>
                                        {[{ label: '1M', months: 1 }, { label: '3M', months: 3 }, { label: '6M', months: 6 }, { label: '12M', months: 12 }].map(p => {
                                            const end = new Date(); const start = new Date(); start.setMonth(start.getMonth() - p.months);
                                            const from = start.toISOString().split('T')[0];
                                            const isActive = wlFilters.dateStart === from;
                                            return (
                                                <button key={p.label}
                                                    className={`filter-pill${isActive ? ' active' : ''}`}
                                                    onClick={e => {
                                                        e.stopPropagation();
                                                        setWlFilters(prev => ({ ...prev, dateStart: from, dateEnd: end.toISOString().split('T')[0] }));
                                                    }}
                                                    style={{ fontSize: 11, padding: '6px 10px', height: 36, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', border: '1px solid var(--border)', borderRadius: 'var(--r-sm, 8px)', background: 'var(--bg-card)', color: 'var(--text-primary)', fontFamily: 'inherit', fontWeight: 600, whiteSpace: 'nowrap' }}>
                                                    {p.label}
                                                </button>
                                            );
                                        })}
                                        {hasAnyFilter && (
                                            <button className="btn btn-sm" onClick={() => setWlFilters({ employeeId: '', departmentId: '', assignmentScope: '', taskStatus: '', dateStart: '', dateEnd: '' })} style={{ height: 36, whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4 }}><X size={12} /> Clear</button>
                                        )}
                                    </div>
                                }
                                headers={['EMPLOYEE', 'TOTAL', 'ACTIVE', 'COMPLETED', 'OVERDUE', 'COMPLETION']}
                                loading={hasAnyFilter ? wlLoading : false}
                                emptyMessage="No workload data available."
                                totalRecords={filteredWorkloads.length}
                            >
                                {filteredWorkloads.map((w, idx) => {
                                    const empTotal = w.activeTaskCount + w.overdueTaskCount;
                                    const pct = w.overdueTaskCount > 0 ? Math.round((1 - w.overdueTaskCount / empTotal) * 100) : 100;
                                    const barColor = pct >= 80 ? 'var(--status-active)' : pct >= 50 ? 'var(--status-pending)' : 'var(--status-failed)';
                                    return (
                                        <tr key={w.employeeId}>
                                            <td>
                                                <div className="coord-dash-emp-cell">
                                                    <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{w.employeeName}</span>
                                                    <div className="coord-dash-emp-meta">
                                                        {(w.role || w.department) && (
                                                            <span>{[w.role, w.department].filter(Boolean).join(' • ')}</span>
                                                        )}
                                                        {w.availabilityStatus?.status && (
                                                            <span className={`coord-dash-avail-pill ${w.availabilityStatus.isAvailable ? 'coord-dash-avail-pill--avail' : 'coord-dash-avail-pill--busy'}`}>
                                                                {w.availabilityStatus.status}
                                                            </span>
                                                        )}
                                                    </div>
                                                </div>
                                            </td>
                                            <td style={{ textAlign: 'center', fontWeight: 700 }}>{empTotal}</td>
                                            <td style={{ textAlign: 'center', color: 'var(--status-pending)', fontWeight: 700 }}>{w.activeTaskCount}</td>
                                            <td style={{ textAlign: 'center', color: 'var(--text-muted)', fontWeight: 700 }}>&mdash;</td>
                                            <td style={{ textAlign: 'center', color: w.overdueTaskCount > 0 ? 'var(--status-failed)' : 'var(--text-muted)', fontWeight: 700 }}>
                                                {w.overdueTaskCount || '0'}
                                            </td>
                                            <td>
                                                {empTotal > 0 ? (
                                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                                        <div style={{ flex: 1, maxWidth: 100, height: 6, background: 'var(--border)', borderRadius: 3, overflow: 'hidden' }}>
                                                            <div style={{ width: `${pct}%`, height: '100%', background: barColor, borderRadius: 3 }} />
                                                        </div>
                                                        <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)' }}>{pct}%</span>
                                                    </div>
                                                ) : <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>&mdash;</span>}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </DataTable>

                            {/* ── Recent Tasks ── */}
                            {effectiveRecentTasks.length > 0 && (
                                <DataTable
                                    title={`Recent Tasks (${effectiveRecentTasks.filter((t: any) => t.taskStatus !== 'Completed' && t.taskStatus !== 'Done').length} active)`}
                                    headers={['#', 'Task', 'Assignee', 'Priority', 'Due Date', 'Status', '']}
                                    loading={false}
                                    emptyMessage="No tasks found."
                                    totalRecords={effectiveRecentTasks.length}
                                >
                                    {effectiveRecentTasks.slice(0, 10).map((t: any) => {
                                        const refDisplay = t.referenceNumber || t.taskId?.slice(0, 8).toUpperCase() || '#';
                                        const status = t.taskStatus || t.status;
                                        const prio = t.priority || 'Medium';
                                        const due = t.dueAt || t.dueDate;
                                        const assignee = t.assignedEmployee || t.assignee?.name || '—';
                                        const isOverdue = due && status !== 'Completed' && status !== 'Done' && new Date(due) < new Date();
                                        return (
                                            <tr key={t.taskId || t.id} onClick={() => onViewTask?.(t)} style={{ cursor: 'pointer' }}>
                                                <td style={{ fontSize: 11, color: '#94a3b8', fontWeight: 600, letterSpacing: '0.04em', whiteSpace: 'nowrap' }}>
                                                    #{refDisplay}
                                                </td>
                                                <td style={{ fontWeight: 600 }}>
                                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                                        <span>{t.taskTitle || t.name}</span>
                                                        {t.isConfidential && (
                                                            <span style={{ fontSize: 9, fontWeight: 700, color: 'var(--status-failed)', background: 'rgba(238,93,80,0.08)', padding: '1px 6px', borderRadius: 4, whiteSpace: 'nowrap' }}>
                                                                <Lock size={9} /> CONFIDENTIAL
                                                            </span>
                                                        )}
                                                    </div>
                                                </td>
                                                <td style={{ fontSize: 13 }}>{assignee}</td>
                                                <td>
                                                    <span style={{
                                                        display: 'inline-flex', alignItems: 'center', gap: 3, padding: '1px 8px', borderRadius: 999, fontSize: 11, fontWeight: 700,
                                                        background: prio === 'Urgent' ? '#fef2f2' : prio === 'High' ? '#fff7ed' : prio === 'Medium' ? '#fffbeb' : '#eff6ff',
                                                        color: prio === 'Urgent' ? '#dc2626' : prio === 'High' ? '#ea580c' : prio === 'Medium' ? '#d97706' : '#2563eb'
                                                    }}>
                                                        {prio}
                                                    </span>
                                                </td>
                                                <td style={{ fontSize: 12, color: isOverdue ? '#dc2626' : 'var(--text-secondary)', fontWeight: isOverdue ? 700 : 400 }}>
                                                    {due ? new Date(due).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—'}
                                                </td>
                                                <td>
                                                    <span style={{
                                                        display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 8px', borderRadius: 999, fontSize: 11, fontWeight: 600,
                                                        background: status === 'Completed' || status === 'Done' ? 'rgba(5,150,105,0.1)' : isOverdue ? 'rgba(220,38,38,0.1)' : 'rgba(0,169,157,0.08)',
                                                        color: status === 'Completed' || status === 'Done' ? '#059669' : isOverdue ? '#dc2626' : 'var(--primary)'
                                                    }}>
                                                        {status || '—'}
                                                    </span>
                                                </td>
                                                <td onClick={e => e.stopPropagation()} style={{ textAlign: 'center' }}>
                                                    <ActionsDropdown
                                                        actions={[
                                                            { label: 'View Details', icon: <Eye size={12} />, onClick: () => onViewTask?.(t) },
                                                        ]}
                                                    />
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </DataTable>
                            )}
                        </div>
                    )}
                </>
            )}
        </div>
    );
};

// --- Tasks Tab ----------------------------------------------------------------

const TASK_STATUS_FILTERS = ['Draft', 'Assigned', 'In Progress', 'Pending Admin Review', 'Done', 'Completed', 'Overdue'];

const PRIORITY_WEIGHTS: Record<string, number> = { Urgent: 4, High: 3, Medium: 2, Low: 1 };

const TasksTab: React.FC<{
    tasks: Task[];
    binTasks: Task[];
    teamMembers: TeamMember[];
    loading: boolean;
    searchQuery: string;
    setSearchQuery: (query: string) => void;
    onView: (id: string) => void;
    onEdit: (id: string) => void;
    onRestore: (taskId: string) => void;
    onEmptyBin: () => void;
    onNewTask: () => void;
}> = ({ tasks, binTasks, teamMembers, loading, searchQuery, setSearchQuery, onView, onEdit, onRestore, onEmptyBin, onNewTask }) => {
    const [filterStatus, setFilterStatus] = useState('');
    const [filterPriority, setFilterPriority] = useState('');
    const [filterEmployee, setFilterEmployee] = useState('');
    const [filterDeadline, setFilterDeadline] = useState('');
    const [sortBy, setSortBy] = useState('');
    const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('asc');
    const [subTab, setSubTab] = useState<'active' | 'bin'>('active');
    const [searchError, setSearchError] = useState('');
    const [taskPage, setTaskPage] = useState(1);

    const deletedTasks = binTasks;

    const handleSearchChange = (val: string) => {
        if (val.length > 150) {
            setSearchError('Search must not exceed 150 characters.');
            return;
        }
        setSearchError('');
        setSearchQuery(val);
    };

    const sorted = [...tasks]
        .filter(t =>
            (!filterStatus || (filterStatus === 'Overdue'
                ? (t.taskStatus !== 'Completed' && t.taskStatus !== 'Done' && t.taskStatus !== 'Cancelled' && !!t.dueAt && new Date(t.dueAt) < new Date())
                : t.taskStatus === filterStatus)) &&
            (!filterPriority || t.priority === filterPriority) &&
            (!filterEmployee || t.assignedTo === filterEmployee) &&
            (!filterDeadline || (t.dueAt && t.dueAt.startsWith(filterDeadline))) &&
            (!searchQuery || t.taskTitle.toLowerCase().includes(searchQuery.toLowerCase()))
        )
        .sort((a, b) => {
            if (!sortBy) return 0;
            const dir = sortOrder === 'asc' ? 1 : -1;
            switch (sortBy) {
                case 'taskTitle':
                    return dir * a.taskTitle.localeCompare(b.taskTitle);
                case 'deadline':
                    return dir * ((a.dueAt ?? '') > (b.dueAt ?? '') ? 1 : -1);
                case 'priority':
                    return dir * ((PRIORITY_WEIGHTS[a.priority] ?? 0) - (PRIORITY_WEIGHTS[b.priority] ?? 0));
                case 'status':
                    return dir * a.taskStatus.localeCompare(b.taskStatus);
                case 'assignedEmployee':
                    return dir * a.assignedEmployee.localeCompare(b.assignedEmployee);
                default:
                    return 0;
            }
        });

    const taskTotalPages = Math.max(1, Math.ceil(sorted.length / PER_PAGE));
    const pagedTasks = subTab === 'active'
        ? sorted.slice((taskPage - 1) * PER_PAGE, taskPage * PER_PAGE)
        : [];

    return (
        <div className="dashboard-content">
            <DataTable
                tabs={[
                    { key: 'active', label: 'Active Tasks', icon: <Package size={14} />, badge: tasks.filter(t => t.taskStatus !== 'Completed' && t.taskStatus !== 'Done').length || undefined },
                    { key: 'bin', label: 'Bin', icon: <Trash2 size={14} />, badge: deletedTasks.length },
                ]}
                activeTab={subTab}
                onTabChange={key => { setSubTab(key as 'active' | 'bin'); setTaskPage(1); }}
                searchQuery={subTab === 'active' ? searchQuery : undefined}
                setSearchQuery={subTab === 'active' ? (val => { handleSearchChange(val); setTaskPage(1); }) : undefined}
                searchPlaceholder="Search tasks..."
                filterElements={subTab === 'active' ? (
                    <>
                        <select value={filterStatus} onChange={e => { setFilterStatus(e.target.value); setTaskPage(1); }}>
                            <option value="">All Statuses</option>
                            {TASK_STATUS_FILTERS.map(s => (
                                <option key={s} value={s}>{s}</option>
                            ))}
                        </select>
                        <select value={filterPriority} onChange={e => { setFilterPriority(e.target.value); setTaskPage(1); }}>
                            <option value="">All Priorities</option>
                            <option value="Urgent">Urgent</option>
                            <option value="High">High</option>
                            <option value="Medium">Medium</option>
                            <option value="Low">Low</option>
                        </select>
                        <SearchableSelect
                            value={filterEmployee}
                            onChange={val => { setFilterEmployee(val); setTaskPage(1); }}
                            placeholder="All Employees"
                            searchPlaceholder="Search employees..."
                            options={teamMembers.map(m => ({ value: m.accountId, label: m.employeeName }))}
                            width={160}
                        />
                        <input type="date" value={filterDeadline}
                            onChange={e => { setFilterDeadline(e.target.value); setTaskPage(1); }}
                            style={{ height: 38, borderRadius: 8, border: '1.5px solid var(--border, #e8ecf4)', padding: '0 12px', fontSize: '0.82rem', fontFamily: 'inherit', background: 'white', color: 'var(--text-primary)', outline: 'none' }} />
                        <select value={sortBy} onChange={e => { setSortBy(e.target.value); setTaskPage(1); }}
                            style={{ borderLeft: '2px solid var(--border, #e8ecf4)', paddingLeft: 12, borderRadius: 0 }}>
                            <option value="">Sort By</option>
                            <option value="taskTitle">Task Title</option>
                            <option value="deadline">Deadline</option>
                            <option value="priority">Priority Level</option>
                            <option value="status">Status</option>
                            <option value="assignedEmployee">Assigned Employee</option>
                        </select>
                        <select value={sortOrder} onChange={e => { setSortOrder(e.target.value as 'asc' | 'desc'); setTaskPage(1); }}>
                            <option value="asc">Ascending</option>
                            <option value="desc">Descending</option>
                        </select>
                    </>
                ) : (
                    deletedTasks.length > 0 ? (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', background: 'rgba(238,93,80,0.06)', border: '1px solid rgba(238,93,80,0.18)', borderRadius: 10, fontSize: 13, color: '#b42318', flex: 1 }}>
                            <Trash2 size={14} />
                            Items in the bin are soft-deleted. You can restore them or empty the bin.
                        </div>
                    ) : undefined
                )}
                actionButton={subTab === 'active' ? {
                    label: 'New Task',
                    icon: <Plus size={14} />,
                    onClick: onNewTask
                } : (
                    deletedTasks.length > 0 ? {
                        label: 'Empty Bin',
                        icon: <Trash2 size={13} />,
                        onClick: onEmptyBin
                    } : undefined
                )}
                headers={['TASK', 'ASSIGNEE', 'PRIORITY', 'DUE DATE'].concat(subTab === 'bin' ? ['ACTIONS'] : [])}
                loading={loading}
                emptyIcon={subTab === 'bin' ? <Trash2 size={24} /> : <Package size={20} />}
                emptyMessage={subTab === 'bin' ? 'Bin is empty' : 'No matching task records found.'}
                currentPage={taskPage} totalPages={taskTotalPages} onPageChange={setTaskPage}
            >
                {searchError && (
                    <tr><td colSpan={subTab === 'bin' ? 5 : 4} style={{ padding: '8px 20px 0', border: 'none' }}>
                        <span style={{ fontSize: 12, color: 'var(--status-failed)' }}>{searchError}</span>
                    </td></tr>
                )}
                {subTab === 'active' && pagedTasks.length > 0 && pagedTasks.map(t => {
                    const od = isEffectivelyOverdue(t);
                    const effectiveStatus = od ? 'Overdue' : t.taskStatus;
                    const refDisplay = t.taskNumber || t.taskReferenceNumber || t.taskId.slice(0, 8).toUpperCase();
                    return (
                        <tr key={t.taskId} onClick={() => onView(t.taskId)} style={{ cursor: 'pointer' }}>
                            <td>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                    <span className={priorityDotClass(t.priority)} />
                                    <div>
                                        <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 6 }}>
                                            <span style={{ fontSize: 10, color: '#94a3b8', fontWeight: 600, letterSpacing: '0.05em' }}>#{refDisplay}</span>
                                            {t.taskTitle}
                                        </div>
                                        <div style={{ marginTop: 4, display: 'flex', alignItems: 'center', gap: 8 }}>
                                            <StatusBadge status={effectiveStatus} size="sm" />
                                        </div>
                                    </div>
                                </div>
                            </td>
                            <td style={{ fontSize: 13, color: 'var(--text-secondary)', fontWeight: 500 }}>{t.assignedEmployee || 'Unassigned'}</td>
                            <td><PrioBadge p={t.priority} /></td>
                            <td style={{ fontSize: 12, color: od ? 'var(--status-failed)' : 'var(--text-secondary)', fontWeight: od ? 700 : 400 }}>{t.dueAt ? formatDeadlineWithRemaining(t.dueAt, { isEffectivelyOverdue: od, isCompleted: t.taskStatus === 'Completed' || t.taskStatus === 'Done' }) : '—'}</td>
                        </tr>
                    );
                })}
                {subTab !== 'active' && deletedTasks.map((t, binIdx) => (
                    <tr key={t.taskId ?? binIdx} style={{ opacity: 0.75 }}>
                        <td>
                            <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--text-primary)', textDecoration: 'line-through', textDecorationColor: 'var(--text-secondary)' }}>
                                {t.taskTitle}
                            </div>
                            {t.taskDescription && (
                                <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2, maxWidth: 280, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {t.taskDescription}
                                </div>
                            )}
                        </td>
                        <td style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                            {t.assignedEmployee || '—'}
                        </td>
                        <td><PrioBadge p={t.priority} /></td>
                        <td style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                            {t.dueAt ? formatDeadlineWithRemaining(t.dueAt, { isCompleted: true }) : '—'}
                        </td>
                        <td>
                            <ActionsDropdown
                                actions={[
                                    {
                                        label: 'Restore',
                                        icon: <CheckCircle2 size={12} />,
                                        onClick: () => onRestore(t.taskId),
                                        variant: 'success'
                                    }
                                ]}
                            />
                        </td>
                    </tr>
                ))}
            </DataTable>
        </div>
    );
};



// --- Task Template Tab ---------------------------------------------------------
const TemplateTab: React.FC<{ teamMembers: TeamMember[] }> = ({ teamMembers }) => {
    return <TaskTemplatesTab teamMembers={teamMembers} />;
};

// --- Team Tab -----------------------------------------------------------------

interface EmpRecDTO {
    recommendationId: string;
    category: string;
    notes: string;
    recommendedByName: string;
    taskTitle: string;
    createdAt: string;
}

const CATEGORY_LABELS: Record<number, string> = {
    0: 'Timeliness',
    1: 'Work Quality',
    2: 'Communication',
    3: 'Other',
};

interface TeamDTO {
    id: string;
    name: string;
    departmentId: string | null;
    departmentName: string | null;
    description: string | null;
    teamLeaderId?: string | null;
    teamLeaderName?: string | null;
    isActive: boolean;
    memberCount: number;
    members: {
        userId: string;
        fullName: string;
        employeeNumber: string;
        role: string | null;
        department: string | null;
        availabilityStatus: string | null;
        isAvailable: boolean;
        isLeader?: boolean;
        joinedAt: string;
    }[];
    createdAt: string;
}

const REC_MONTH_PRESETS = [
    { label: '1m', months: 1 },
    { label: '3m', months: 3 },
    { label: '6m', months: 6 },
    { label: '12m', months: 12 },
] as const;

export const TeamTab: React.FC<{
    tasks: Task[];
    teamMembers: TeamMember[];
    onView: (id: string) => void;
    embedded?: boolean;
}> = ({ tasks, teamMembers, onView, embedded = false }) => {
    const [teams, setTeams] = useState<TeamDTO[]>([]);
    const [teamsLoading, setTeamsLoading] = useState(false);
    const [teamsError, setTeamsError] = useState('');
    const [selectedMemberId, setSelectedMemberId] = useState('');

    // Create / edit modal state
    const [showTeamModal, setShowTeamModal] = useState(false);
    const [showConfirmTeamModal, setShowConfirmTeamModal] = useState(false);
    const [editingTeam, setEditingTeam] = useState<TeamDTO | null>(null);
    const [departmentsList, setDepartmentsList] = useState<Array<{ id: string; name: string }>>([]);
    const [deptEmployees, setDeptEmployees] = useState<Array<{ id: string; fullName: string; role?: string; employeeNumber?: string }>>([]);
    const [deptEmployeesLoading, setDeptEmployeesLoading] = useState(false);
    const [teamMemberSearch, setTeamMemberSearch] = useState('');
    const [teamSearch, setTeamSearch] = useState('');
    const [teamForm, setTeamForm] = useState({
        name: '',
        description: '',
        departmentId: '',
        teamLeaderId: '',
        memberUserIds: [] as string[],
    });
    const [teamSaving, setTeamSaving] = useState(false);
    const [teamError, setTeamError] = useState('');

    // Remove member confirmation state
    const [removeMemberConfirm, setRemoveMemberConfirm] = useState<{ teamId: string; memberId: string; memberName: string; teamName: string } | null>(null);

    const fetchDepartments = useCallback(async () => {
        try {
            const res = await api.get('/api/Department', { pageSize: 100 });
            const body = res?.data;
            const list: any[] = Array.isArray(body?.data?.items) ? body.data.items : (Array.isArray(body?.data) ? body.data : (Array.isArray(body) ? body : []));
            if (list.length > 0) {
                setDepartmentsList(list.map((d: any) => ({
                    id: String(d.id ?? d.departmentId),
                    name: d.name ?? d.departmentName ?? 'Department',
                })));
                return;
            }
        } catch { }

        // Fallback: build from existing team/user records if API empty
        try {
            const userRes = await api.get('/api/User', { pageSize: 100 });
            const uData = userRes?.data?.data?.items || userRes?.data?.items || [];
            const deptMap = new Map<string, string>();
            uData.forEach((u: any) => {
                if (u.departmentId && u.departmentName) {
                    deptMap.set(String(u.departmentId), u.departmentName);
                }
            });
            if (deptMap.size > 0) {
                setDepartmentsList(Array.from(deptMap.entries()).map(([id, name]) => ({ id, name })));
            }
        } catch { }
    }, []);

    useEffect(() => {
        fetchDepartments();
    }, [fetchDepartments]);

    const fetchDeptEmployeesForTeam = async (deptId: string) => {
        if (!deptId) {
            setDeptEmployees([]);
            return;
        }
        setDeptEmployeesLoading(true);
        try {
            // Priority 1: dedicated roster endpoint for exact department members
            const rosterRes = await api.get(`/api/Department/roster/${deptId}`);
            const rData = rosterRes?.data?.data;
            if (rosterRes?.data?.isSuccess && rData?.members && Array.isArray(rData.members) && rData.members.length > 0) {
                setDeptEmployees(rData.members.map((u: any) => ({
                    id: String(u.id ?? u.userId),
                    fullName: (u.fullName ?? `${u.firstName ?? ''} ${u.lastName ?? ''}`).trim(),
                    role: u.role ?? u.roleName ?? u.jobPositionName ?? '',
                    employeeNumber: u.employeeNumber ?? '',
                })));
                setDeptEmployeesLoading(false);
                return;
            }
        } catch { }

        try {
            // Priority 2: query users filtered strictly by departmentId
            const res = await api.get('/api/User', {
                departmentId: deptId,
                pageSize: 100,
                status: 'Active',
            });
            const rd = res.data;
            const raw = rd?.data?.items ?? (Array.isArray(rd?.data) ? rd.data : (Array.isArray(rd) ? rd : rd?.$values ?? []));
            if (raw.length > 0) {
                const list = raw
                    .filter((u: any) => !u.departmentId || String(u.departmentId).toLowerCase() === deptId.toLowerCase())
                    .map((u: any) => ({
                        id: String(u.id ?? u.userId ?? u.employeeId),
                        fullName: (u.fullName ?? `${u.firstName ?? ''} ${u.lastName ?? ''}`).trim(),
                        role: u.roleName ?? (typeof u.role === 'string' ? u.role : ''),
                        employeeNumber: u.employeeNumber ?? u.EmployeeNumber ?? '',
                    }));
                setDeptEmployees(list);
                setDeptEmployeesLoading(false);
                return;
            }
        } catch { }

        // Priority 3: Fallback strictly filtered to the target department
        const targetDeptName = departmentsList.find(d => d.id === deptId)?.name;
        const fallback = teamMembers
            .filter(m => (m.departmentId && String(m.departmentId).toLowerCase() === deptId.toLowerCase()) || (targetDeptName && m.department === targetDeptName))
            .map(m => ({
                id: m.accountId,
                fullName: m.employeeName,
                role: m.role,
            }));
        setDeptEmployees(fallback);
        setDeptEmployeesLoading(false);
    };

    const handleDeptChange = (newDeptId: string) => {
        setTeamMemberSearch('');
        // Rule: team is strictly under one department. If department changes, clear previous team leader and members.
        setTeamForm(p => ({
            ...p,
            departmentId: newDeptId,
            teamLeaderId: '',
            memberUserIds: [],
        }));
        if (newDeptId) {
            fetchDeptEmployeesForTeam(newDeptId);
        } else {
            setDeptEmployees([]);
        }
    };

    // Delete confirmation
    const [deleteTeamId, setDeleteTeamId] = useState<string | null>(null);
    const [deleting, setDeleting] = useState(false);

    // Add-member state (per team card)
    const [addMembersTeamId, setAddMembersTeamId] = useState<string | null>(null);
    const [addMemberIds, setAddMemberIds] = useState<string[]>([]);
    const [addingMembers, setAddingMembers] = useState(false);

    // Recommendation history modal
    const [showRecModal, setShowRecModal] = useState(false);
    const [recEmployeeId, setRecEmployeeId] = useState('');
    const [recEmployeeName, setRecEmployeeName] = useState('');
    const [recPreset, setRecPreset] = useState<number | null>(null);
    const [empRecommendations, setEmpRecommendations] = useState<EmpRecDTO[]>([]);
    const [recLoading, setRecLoading] = useState(false);
    const [recError, setRecError] = useState('');
    const [recPage, setRecPage] = useState(1);
    const [recTotalPages, setRecTotalPages] = useState(1);
    const [recTotalRecords, setRecTotalRecords] = useState(0);
    const REC_PAGE_SIZE = 8;

    const { success, error } = useToast();

    // Employees who are already in a team (from the fetched team memberships)
    const assignedUserIds = useMemo(() => {
        const set = new Set<string>();
        teams.forEach(t => t.members.forEach(m => set.add(m.userId)));
        return set;
    }, [teams]);

    // Hierarchy Filter State: Department > Team
    const [filterDept, setFilterDept] = useState<string>('');
    const [filterTeamId, setFilterTeamId] = useState<string>('');

    const departmentOptions = useMemo(() => {
        const set = new Set<string>();
        ['Coordinator & Customer Service Team', 'Dispatch Team', 'Forwarding Team'].forEach(d => set.add(d));
        teams.forEach(t => {
            if (t.departmentName) set.add(t.departmentName);
        });
        return Array.from(set);
    }, [teams]);

    const availableTeamsForFilter = useMemo(() => {
        if (!filterDept) return teams;
        return teams.filter(t => (t.departmentName || 'Unassigned') === filterDept);
    }, [teams, filterDept]);

    const filteredTeams = useMemo(() => {
        const q = teamSearch.trim().toLowerCase();
        return teams.filter(t => {
            if (filterDept && (t.departmentName || 'Unassigned') !== filterDept) return false;
            if (filterTeamId && t.id !== filterTeamId) return false;
            if (q) {
                const matchName = (t.name || '').toLowerCase().includes(q);
                const matchDept = (t.departmentName || '').toLowerCase().includes(q);
                const matchLeader = (t.teamLeaderName || '').toLowerCase().includes(q);
                const matchMember = t.members.some(m => (m.fullName || '').toLowerCase().includes(q));
                if (!matchName && !matchDept && !matchLeader && !matchMember) return false;
            }
            return true;
        });
    }, [teams, filterDept, filterTeamId, teamSearch]);

    const groupedTeams = useMemo(() => {
        const map = new Map<string, TeamDTO[]>();
        filteredTeams.forEach(t => {
            const dept = t.departmentName || 'Unassigned Department';
            if (!map.has(dept)) map.set(dept, []);
            map.get(dept)!.push(t);
        });
        return map;
    }, [filteredTeams]);

    const fetchTeams = useCallback(async () => {
        setTeamsLoading(true);
        setTeamsError('');
        try {
            const res = await api.get('/api/Team?pageNumber=1&pageSize=100');
            const json = res.data;
            const d = json?.data;
            if (json?.isSuccess && d?.items) {
                setTeams(d.items);
            } else {
                setTeams([]);
            }
        } catch {
            setTeamsError('Failed to load teams.');
            setTeams([]);
        } finally {
            setTeamsLoading(false);
        }
    }, []);

    useEffect(() => { fetchTeams(); }, [fetchTeams]);

    const openCreate = () => {
        setEditingTeam(null);
        setTeamMemberSearch('');
        const initialDept = departmentsList.length === 1 ? departmentsList[0].id : '';
        setTeamForm({
            name: '',
            description: '',
            departmentId: initialDept,
            teamLeaderId: '',
            memberUserIds: [],
        });
        if (initialDept) {
            fetchDeptEmployeesForTeam(initialDept);
        } else {
            setDeptEmployees([]);
        }
        setTeamError('');
        setShowTeamModal(true);
    };

    const openEdit = (t: TeamDTO) => {
        setEditingTeam(t);
        setTeamMemberSearch('');
        setTeamForm({
            name: t.name,
            description: t.description ?? '',
            departmentId: t.departmentId || '',
            teamLeaderId: t.teamLeaderId || '',
            memberUserIds: t.members.map(m => m.userId),
        });
        if (t.departmentId) {
            fetchDeptEmployeesForTeam(t.departmentId);
        } else {
            setDeptEmployees([]);
        }
        setTeamError('');
        setShowTeamModal(true);
    };

    const handleSaveTeam = async () => {
        if (!teamForm.name.trim()) { setTeamError('Team name is required.'); return; }
        if (!teamForm.departmentId) { setTeamError('Department is required. A team must belong to a specific department.'); return; }
        setTeamSaving(true);
        setTeamError('');
        try {
            if (editingTeam) {
                await api.put(`/api/Team/${editingTeam.id}`, {
                    name: teamForm.name.trim(),
                    description: teamForm.description.trim() || null,
                    departmentId: teamForm.departmentId || null,
                    teamLeaderId: teamForm.teamLeaderId || null,
                    isActive: true,
                });
                // Replace members: remove all then re-add the selected ones.
                const current = teams.find(t => t.id === editingTeam.id);
                const toRemove = (current?.members ?? []).map(m => m.userId).filter(uid => !teamForm.memberUserIds.includes(uid));
                const toAdd = teamForm.memberUserIds.filter(uid => !(current?.members ?? []).some(m => m.userId === uid));
                if (toRemove.length > 0) {
                    await Promise.all(toRemove.map(uid => api.delete(`/api/Team/${editingTeam.id}/members/${uid}`)));
                }
                if (toAdd.length > 0) {
                    await api.post(`/api/Team/${editingTeam.id}/members`, { memberUserIds: toAdd });
                }
                success('Team updated successfully.');
            } else {
                const body: any = {
                    name: teamForm.name.trim(),
                    description: teamForm.description.trim() || null,
                    departmentId: teamForm.departmentId || null,
                    teamLeaderId: teamForm.teamLeaderId || null,
                };
                if (teamForm.memberUserIds.length > 0) body.memberUserIds = teamForm.memberUserIds;
                await api.post('/api/Team', body);
                success('Team created successfully.');
            }
            setShowTeamModal(false);
            await fetchTeams();
        } catch (err: any) {
            setTeamError(err?.response?.data?.message || err?.message || 'Failed to save team.');
        } finally {
            setTeamSaving(false);
        }
    };

    const handleDeleteTeam = async () => {
        if (!deleteTeamId) return;
        setDeleting(true);
        try {
            await api.delete(`/api/Team/${deleteTeamId}`);
            success('Team deleted; members unassigned.');
            setDeleteTeamId(null);
            await fetchTeams();
        } catch (err: any) {
            error(err?.response?.data?.message || err?.message || 'Failed to delete team.');
        } finally {
            setDeleting(false);
        }
    };

    const handleAddMembers = async () => {
        if (!addMembersTeamId || addMemberIds.length === 0) return;
        setAddingMembers(true);
        try {
            await api.post(`/api/Team/${addMembersTeamId}/members`, { memberUserIds: addMemberIds });
            success('Member(s) added to team.');
            setAddMembersTeamId(null);
            setAddMemberIds([]);
            await fetchTeams();
        } catch (err: any) {
            error(err?.response?.data?.message || err?.message || 'Failed to add members.');
        } finally {
            setAddingMembers(false);
        }
    };

    const handleRemoveMember = async (teamId: string, memberUserId: string) => {
        try {
            await api.delete(`/api/Team/${teamId}/members/${memberUserId}`);
            success('Member removed from team.');
            await fetchTeams();
        } catch (err: any) {
            error(err?.response?.data?.message || err?.message || 'Failed to remove member.');
        }
    };

    const fetchEmpRecommendations = async (empId: string, empName: string, months: number | null, page: number = 1) => {
        setRecLoading(true);
        setRecError('');
        setEmpRecommendations([]);
        setRecEmployeeId(empId);
        setRecEmployeeName(empName);
        setRecPreset(months);
        setRecPage(page);
        try {
            const params: any = { pageNumber: page, pageSize: REC_PAGE_SIZE };
            if (months) {
                const from = new Date();
                from.setMonth(from.getMonth() - months);
                from.setHours(0, 0, 0, 0);
                params.dateFrom = from.toISOString();
            }
            const res = await api.get<any>(`/api/users/${empId}/recommendations`, { params });
            const json = res.data;
            const d = json?.data;
            const list: any[] = json.isSuccess && Array.isArray(d?.items) ? d.items : (json.isSuccess && Array.isArray(d) ? d : []);
            setEmpRecommendations(list.map((r: any) => ({
                recommendationId: r.id ?? r.recommendationId,
                category: CATEGORY_LABELS[r.category as number] ?? String(r.category),
                notes: r.notes ?? '',
                recommendedByName: r.coordinatorName ?? '',
                taskTitle: r.taskTitle ?? '',
                createdAt: r.createdAt ?? '',
            })));
            setRecTotalPages(d?.totalPages || 1);
            setRecTotalRecords(d?.totalCount ?? list.length);
        } catch (err: any) {
            setRecError(err?.response?.data?.message || err?.message || 'Failed to load recommendations.');
            setRecTotalPages(1);
            setRecTotalRecords(0);
        } finally {
            setRecLoading(false);
        }
    };

    const openRecommendations = (empId: string, empName: string) => {
        setShowRecModal(true);
        fetchEmpRecommendations(empId, empName, null, 1);
    };

    const unassignedEmployees = teamMembers.filter(m => !assignedUserIds.has(m.accountId));

    // Selected member's tasks (used when a member is picked from a team dropdown)
    const selectedEmployeeName = teamMembers.find(m => m.accountId === selectedMemberId)?.employeeName;

    const deptSelect = (
        <select
            className={embedded ? 'dt-filter-select' : undefined}
            value={filterDept}
            onChange={e => {
                const newDept = e.target.value;
                setFilterDept(newDept);
                if (filterTeamId) {
                    const team = teams.find(t => t.id === filterTeamId);
                    if (team && (team.departmentName || 'Unassigned') !== newDept) {
                        setFilterTeamId('');
                    }
                }
            }}
            style={embedded ? undefined : { height: 32, borderRadius: 8, border: '1.5px solid var(--border)', padding: '0 10px', fontSize: 12, background: '#fff', outline: 'none' }}
        >
            <option value="">All Departments</option>
            {departmentOptions.map(dept => (
                <option key={dept} value={dept}>{dept}</option>
            ))}
        </select>
    );

    const teamSelect = (
        <select
            className={embedded ? 'dt-filter-select' : undefined}
            value={filterTeamId}
            onChange={e => {
                const newTeamId = e.target.value;
                setFilterTeamId(newTeamId);
                if (newTeamId) {
                    const team = teams.find(t => t.id === newTeamId);
                    if (team?.departmentName && !filterDept) {
                        setFilterDept(team.departmentName);
                    }
                }
            }}
            style={embedded ? undefined : { height: 32, borderRadius: 8, border: '1.5px solid var(--border)', padding: '0 10px', fontSize: 12, background: '#fff', outline: 'none' }}
        >
            <option value="">All Teams ({availableTeamsForFilter.length})</option>
            {availableTeamsForFilter.map(t => (
                <option key={t.id} value={t.id}>{t.name}</option>
            ))}
        </select>
    );

    return (
        <div className={embedded ? undefined : 'dashboard-content'}>
            <div className={embedded ? 'card table-card' : 'card'} style={{ marginBottom: 16 }}>
                {embedded ? (
                    <div style={{ padding: '16px 20px 14px', borderBottom: '1px solid var(--border)', marginBottom: 16 }}>
                        <div className="dt-toolbar" style={{ marginBottom: 0 }}>
                            <div className="dt-toolbar-left" style={{ flex: 1, minWidth: 0 }}>
                                <div className="dt-search-wrap" style={{ width: 'auto', minWidth: 200, maxWidth: 320 }}>
                                    <div className="table-card-search-input-wrap">
                                        <Search size={14} className="table-card-search-icon" />
                                        <input
                                            type="text"
                                            placeholder="Search by team or member…"
                                            value={teamSearch}
                                            onChange={e => setTeamSearch(e.target.value)}
                                            className="table-card-search-input"
                                        />
                                    </div>
                                </div>
                                {deptSelect}
                                {teamSelect}
                                {(filterDept || filterTeamId || teamSearch) && (
                                    <button
                                        type="button"
                                        className="btn btn-outline btn-sm"
                                        onClick={() => { setFilterDept(''); setFilterTeamId(''); setTeamSearch(''); }}
                                        style={{ padding: '0 10px', fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 4 }}
                                    >
                                        <X size={12} /> Clear
                                    </button>
                                )}
                            </div>
                            <div className="dt-toolbar-right" style={{ marginLeft: 'auto', flexShrink: 0 }}>
                                <button className="btn btn-primary" onClick={openCreate} style={{ marginLeft: 'auto' }}>
                                    <Plus size={14} /><span>Create Team</span>
                                </button>
                            </div>
                        </div>
                    </div>
                ) : (
                    <>
                        <div className="card-header-layout" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px' }}>
                            <h3 style={{ margin: 0, fontSize: 16 }}>Team Management</h3>
                            <button className="btn btn-teal btn-sm" onClick={openCreate} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                <Plus size={14} /> Create Team
                            </button>
                        </div>

                        {/* Department > Team Hierarchy Filter Bar */}
                        <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '0 20px 16px', flexWrap: 'wrap', borderBottom: '1px solid var(--border)', marginBottom: 16 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 600, color: 'var(--text-secondary)' }}>
                                <Filter size={15} style={{ color: 'var(--primary)' }} />
                                <span>Filter:</span>
                            </div>

                            {/* Department Filter */}
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>Department:</span>
                                {deptSelect}
                            </div>

                            {/* Team Filter */}
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>Team:</span>
                                {teamSelect}
                            </div>

                            {/* Reset Button */}
                            {(filterDept || filterTeamId) && (
                                <button
                                    className="btn btn-outline btn-sm"
                                    onClick={() => { setFilterDept(''); setFilterTeamId(''); }}
                                    style={{ height: 30, padding: '0 8px', fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 4 }}
                                >
                                    <X size={12} /> Clear Filter
                                </button>
                            )}

                            <span style={{ fontSize: 11, color: 'var(--text-secondary)', marginLeft: 'auto' }}>
                                Showing <strong>{filteredTeams.length}</strong> of <strong>{teams.length}</strong> teams
                            </span>
                        </div>
                    </>
                )}

                {teamsLoading ? (
                    <div className="empty-state"><Loader2 size={22} className="spin" /><p>Loading teams...</p></div>
                ) : teamsError ? (
                    <div className="empty-state"><AlertCircle size={22} /><p>{teamsError}</p></div>
                ) : teams.length === 0 ? (
                    <div className="empty-state"><Users size={22} /><p>No teams yet. Create a team to get started.</p></div>
                ) : filteredTeams.length === 0 ? (
                    <div className="empty-state"><Users size={22} /><p>No teams matching selected filters.</p></div>
                ) : (
                    <div style={{ padding: '0 20px 20px', display: 'flex', flexDirection: 'column', gap: 20 }}>
                        {Array.from(groupedTeams.entries()).map(([deptName, deptTeams]) => (
                            <div key={deptName} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                                <div className="team-dept-group-header">
                                    {embedded ? (
                                        <span style={{
                                            width: 28,
                                            height: 28,
                                            borderRadius: 8,
                                            background: 'var(--teal-bg, rgba(0, 169, 157, 0.08))',
                                            color: 'var(--teal-dark, #007A72)',
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            flexShrink: 0,
                                        }}>
                                            <Building size={15} />
                                        </span>
                                    ) : (
                                        <Building size={15} style={{ color: 'var(--primary)' }} />
                                    )}
                                    <span className="team-dept-group-title" style={embedded ? { color: 'var(--navy, #1A2238)' } : undefined}>{deptName}</span>
                                    <span className="badge badge-blue" style={{ fontSize: 11 }}>
                                        {deptTeams.length} team{deptTeams.length !== 1 ? 's' : ''}
                                    </span>
                                    <div className="team-dept-group-line" />
                                </div>

                                <div style={{ display: 'grid', gridTemplateColumns: embedded && deptTeams.length === 1 ? '1fr' : 'repeat(auto-fill, minmax(340px, 1fr))', gap: 16 }}>
                                    {deptTeams.map(t => (
                                        <div
                                            key={t.id}
                                            className="card"
                                            style={embedded ? {
                                                padding: 18,
                                                display: 'flex',
                                                flexDirection: 'column',
                                                gap: 12,
                                                background: 'linear-gradient(135deg, rgba(0, 169, 157, 0.13) 0%, rgba(2, 132, 199, 0.08) 42%, var(--s1, #F7F9FF) 78%, var(--s0, #FFFFFF) 100%)',
                                                border: '1px solid var(--border-h, #CBD5E1)',
                                                borderTop: '3px solid var(--teal, #00A99D)',
                                                borderRadius: 12,
                                                boxShadow: '0 4px 14px rgba(0, 169, 157, 0.08), 0 1px 4px rgba(15, 23, 42, 0.04)',
                                            } : { padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}
                                        >
                                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 0 }}>
                                                    {embedded && (
                                                        <span style={{
                                                            width: 28,
                                                            height: 28,
                                                            borderRadius: 8,
                                                            background: 'var(--info-bg, rgba(2, 132, 199, 0.1))',
                                                            color: 'var(--info, #0284C7)',
                                                            display: 'inline-flex',
                                                            alignItems: 'center',
                                                            justifyContent: 'center',
                                                            flexShrink: 0,
                                                        }}>
                                                            <Users size={14} />
                                                        </span>
                                                    )}
                                                    <span style={{ fontWeight: 700, fontSize: embedded ? 15 : 14, color: 'var(--tp, var(--text-primary))', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.name}</span>
                                                    <span className="badge badge-blue">{t.memberCount} member{t.memberCount !== 1 ? 's' : ''}</span>
                                                </div>
                                                <ActionsDropdown
                                                    actions={[
                                                        { label: 'Edit Team', icon: <Pencil size={13} />, onClick: () => openEdit(t) },
                                                        { label: 'Delete Team', icon: <Trash2 size={13} />, onClick: () => setDeleteTeamId(t.id), variant: 'danger' }
                                                    ]}
                                                />
                                            </div>
                                            {t.description && (
                                                <div style={{ fontSize: embedded ? 13 : 12, lineHeight: 1.5, color: embedded ? 'var(--ts, #374151)' : 'var(--text-secondary)' }}>
                                                    {t.description}
                                                </div>
                                            )}
                                            {embedded ? (
                                                (t.departmentName || t.teamLeaderName) && (
                                                    <div style={{
                                                        display: 'flex',
                                                        flexWrap: 'wrap',
                                                        alignItems: 'center',
                                                        gap: '8px 20px',
                                                        padding: '9px 12px',
                                                        borderRadius: 8,
                                                        background: 'var(--s2, #F0F4FF)',
                                                        border: '1px solid var(--border-h, #CBD5E1)',
                                                        fontSize: 12,
                                                    }}>
                                                        {t.departmentName && (
                                                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--ts, #374151)' }}>
                                                                <Building size={13} style={{ color: 'var(--info, #0284C7)' }} />
                                                                <span style={{ color: 'var(--tt, #6B7280)', fontWeight: 500 }}>Department:</span>
                                                                <span style={{ color: 'var(--tp, #0F172A)', fontWeight: 600 }}>{t.departmentName}</span>
                                                            </div>
                                                        )}
                                                        {t.teamLeaderName && (
                                                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--ts, #374151)' }}>
                                                                <Users size={13} style={{ color: 'var(--teal-dark, #007A72)' }} />
                                                                <span style={{ color: 'var(--tt, #6B7280)', fontWeight: 500 }}>Team Leader:</span>
                                                                <span style={{ color: 'var(--teal-dark, #007A72)', fontWeight: 700 }}>{t.teamLeaderName}</span>
                                                            </div>
                                                        )}
                                                    </div>
                                                )
                                            ) : (
                                                <>
                                                    {t.departmentName && <div style={{ fontSize: 11, color: '#94a3b8' }}>Department: {t.departmentName}</div>}
                                                    {t.teamLeaderName && (
                                                        <div style={{ fontSize: 11, color: 'var(--primary, #2563eb)', fontWeight: 600 }}>
                                                            Team Leader: {t.teamLeaderName}
                                                        </div>
                                                    )}
                                                </>
                                            )}

                                            {/* Member dropdown */}
                                            <div style={embedded ? {
                                                fontSize: 11,
                                                fontWeight: 700,
                                                letterSpacing: '0.05em',
                                                color: 'var(--navy, #1A2238)',
                                                paddingTop: 8,
                                                borderTop: '1px solid var(--divider, #E2E8F0)',
                                            } : { fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>
                                                MEMBERS
                                            </div>
                                            {t.members.length === 0 ? (
                                                <div style={{ fontSize: 12, color: embedded ? 'var(--tt, #6B7280)' : '#94a3b8' }}>No members assigned.</div>
                                            ) : (
                                                <select
                                                    value={selectedMemberId && t.members.some(m => m.userId === selectedMemberId) ? selectedMemberId : ''}
                                                    onChange={e => setSelectedMemberId(e.target.value)}
                                                    style={{ height: 36, borderRadius: 8, border: '1px solid var(--border, #E2E8F0)', padding: '0 10px', fontSize: 12.5, color: 'var(--tp, #0F172A)', width: '100%', boxSizing: 'border-box', outline: 'none', background: embedded ? 'var(--s1, #F7F9FF)' : 'var(--s0, #FFFFFF)' }}
                                                >
                                                    <option value="">Select a member…</option>
                                                    {t.members.map(m => (
                                                        <option key={m.userId} value={m.userId}>{m.fullName}{m.role ? ` — ${m.role}` : ''}</option>
                                                    ))}
                                                </select>
                                            )}

                                            {/* Member rows with transfer + remove */}
                                            <div style={embedded && deptTeams.length === 1 ? {
                                                display: 'grid',
                                                gridTemplateColumns: t.members.length <= 1 ? '1fr' : 'repeat(auto-fit, minmax(360px, 1fr))',
                                                gap: 10,
                                            } : { display: 'flex', flexDirection: 'column', gap: 8 }}>
                                                {t.members.map(m => {
                                                    const isLeader = Boolean(m.isLeader || (t.teamLeaderId && m.userId === t.teamLeaderId));
                                                    return (
                                                        <div
                                                            key={m.userId}
                                                            style={{
                                                                display: 'flex',
                                                                alignItems: 'center',
                                                                gap: 10,
                                                                border: embedded && isLeader ? '1px solid var(--teal-ring, rgba(0, 169, 157, 0.22))' : '1px solid var(--border, #E2E8F0)',
                                                                borderRadius: 8,
                                                                padding: embedded ? '9px 12px' : '6px 8px',
                                                                background: embedded ? (isLeader ? 'var(--teal-bg, rgba(0, 169, 157, 0.08))' : 'var(--s1, #F7F9FF)') : 'var(--s0, #FFFFFF)',
                                                            }}
                                                        >
                                                            {embedded && (
                                                                <div style={{
                                                                    width: 32,
                                                                    height: 32,
                                                                    borderRadius: '50%',
                                                                    background: isLeader ? 'var(--teal, #00A99D)' : 'var(--s2, #F0F4FF)',
                                                                    color: isLeader ? '#FFFFFF' : 'var(--navy, #1A2238)',
                                                                    border: isLeader ? 'none' : '1px solid var(--border-h, #CBD5E1)',
                                                                    display: 'flex',
                                                                    alignItems: 'center',
                                                                    justifyContent: 'center',
                                                                    fontSize: 12,
                                                                    fontWeight: 700,
                                                                    flexShrink: 0,
                                                                }}>
                                                                    {m.fullName.charAt(0).toUpperCase()}
                                                                </div>
                                                            )}
                                                            <div style={{ flex: 1, minWidth: 0 }}>
                                                                <div style={{ fontSize: embedded ? 13 : 12, fontWeight: 600, color: 'var(--tp, #0F172A)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', gap: 6 }}>
                                                                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{m.fullName}</span>
                                                                    {isLeader && (
                                                                        <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--info, #0284C7)', background: 'var(--info-bg, rgba(2, 132, 199, 0.1))', padding: '1px 6px', borderRadius: 4, flexShrink: 0 }}>
                                                                            Leader
                                                                        </span>
                                                                    )}
                                                                </div>
                                                                <div style={{ fontSize: embedded ? 11.5 : 10, color: embedded ? 'var(--tt, #6B7280)' : '#94a3b8' }}>
                                                                    {m.employeeNumber}{m.department ? ` · ${m.department}` : ''}{embedded && m.role ? ` · ${m.role}` : ''}
                                                                </div>
                                                            </div>
                                                            <button
                                                                className="btn btn-sm"
                                                                onClick={() => openRecommendations(m.userId, m.fullName)}
                                                                title="Recommendation history"
                                                                style={embedded ? {
                                                                    padding: '5px 10px',
                                                                    display: 'inline-flex',
                                                                    alignItems: 'center',
                                                                    gap: 5,
                                                                    fontSize: 12,
                                                                    background: 'var(--s0, #FFFFFF)',
                                                                    border: '1px solid var(--border-h, #CBD5E1)',
                                                                    color: 'var(--navy, #1A2238)',
                                                                } : { padding: '4px 8px', display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12 }}
                                                            >
                                                                <Lightbulb size={12} style={embedded ? { color: 'var(--warn, #D97706)' } : undefined} /> Recs
                                                            </button>
                                                            <button
                                                                className="btn btn-sm"
                                                                onClick={() => setRemoveMemberConfirm({ teamId: t.id, memberId: m.userId, memberName: m.fullName, teamName: t.name })}
                                                                title="Remove from team"
                                                                style={embedded ? {
                                                                    padding: '5px 7px',
                                                                    color: 'var(--err, #DC2626)',
                                                                    background: 'var(--err-bg, rgba(220, 38, 38, 0.1))',
                                                                    border: '1px solid var(--err-r, rgba(220, 38, 38, 0.2))',
                                                                } : { padding: '4px 6px', color: 'var(--err, #dc2626)' }}
                                                            >
                                                                <X size={13} />
                                                            </button>
                                                        </div>
                                                    );
                                                })}
                                            </div>

                                            {/* Add members (filtered to same department) */}
                                            {(() => {
                                                const deptUnassigned = unassignedEmployees.filter(m =>
                                                    !t.departmentId || !m.departmentId || String(m.departmentId).toLowerCase() === String(t.departmentId).toLowerCase() || (t.departmentName && m.department === t.departmentName)
                                                );
                                                if (deptUnassigned.length === 0) return null;
                                                return (
                                                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 2 }}>
                                                        <select
                                                            value={addMembersTeamId === t.id ? addMemberIds[0] ?? '' : ''}
                                                            onChange={e => { setAddMembersTeamId(t.id); setAddMemberIds(e.target.value ? [e.target.value] : []); }}
                                                            style={{ flex: 1, height: 32, borderRadius: 8, border: '1.5px solid var(--border)', padding: '0 8px', fontSize: 12, outline: 'none', background: '#fff' }}
                                                        >
                                                            <option value="">Add member…</option>
                                                            {deptUnassigned.map(m => (
                                                                <option key={m.accountId} value={m.accountId}>{m.employeeName}</option>
                                                            ))}
                                                        </select>
                                                        <button
                                                            className="btn btn-primary btn-sm"
                                                            disabled={addMembersTeamId !== t.id || addMemberIds.length === 0 || addingMembers}
                                                            onClick={handleAddMembers}
                                                            style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
                                                        >
                                                            {addingMembers && addMembersTeamId === t.id ? <Loader2 size={12} className="spin" /> : <Plus size={12} />} Add
                                                        </button>
                                                    </div>
                                                );
                                            })()}
                                        </div>
                                    ))}
                                </div>
                            </div>
                        ))}
                    </div>
                )}
            </div>

            {/* Workload Distribution by Teams (Card View) */}
            <div className="card" style={{ padding: '20px 22px' }}>
                <div className="card-header-layout" style={{ marginBottom: 14 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <Users size={18} style={{ color: 'var(--teal, #00A99D)' }} />
                        <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>Team Workload Distribution</h3>
                    </div>
                    <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                        Showing workload by team ({filteredTeams.length} teams)
                    </span>
                </div>

                {filteredTeams.length === 0 ? (
                    <EmptyState icon={<Users size={24} />} title="No teams available for workload distribution" />
                ) : (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(360px, 1fr))', gap: 16 }}>
                        {filteredTeams.map(t => {
                            // Map members of this team to their task statistics
                            const memberWorkloads = t.members.map(m => {
                                const mTasks = tasks.filter(task => {
                                    const assigned = (task.assignedEmployee || '').toLowerCase();
                                    return assigned === m.fullName.toLowerCase() ||
                                        (task as any).assignedTo === m.userId;
                                });
                                const completed = mTasks.filter(task => task.taskStatus === 'Completed').length;
                                const inProgress = mTasks.filter(task => task.taskStatus === 'In Progress' || task.taskStatus === 'In review').length;
                                const total = mTasks.length;
                                const pct = total > 0 ? Math.round((completed / total) * 100) : 0;
                                return {
                                    member: m,
                                    completed,
                                    inProgress,
                                    total,
                                    pct,
                                };
                            });

                            const teamTotalTasks = memberWorkloads.reduce((acc, curr) => acc + curr.total, 0);
                            const teamCompletedTasks = memberWorkloads.reduce((acc, curr) => acc + curr.completed, 0);
                            const teamInProgressTasks = memberWorkloads.reduce((acc, curr) => acc + curr.inProgress, 0);
                            const teamPct = teamTotalTasks > 0 ? Math.round((teamCompletedTasks / teamTotalTasks) * 100) : 0;

                            return (
                                <div
                                    key={t.id}
                                    style={{
                                        background: 'var(--s0, #ffffff)',
                                        border: '1px solid var(--border, #E2E8F0)',
                                        borderRadius: 12,
                                        padding: '16px 18px',
                                        display: 'flex',
                                        flexDirection: 'column',
                                        gap: 14,
                                        boxShadow: '0 1px 3px rgba(15, 23, 42, 0.04)',
                                        transition: 'all 0.2s ease',
                                    }}
                                >
                                    {/* Team Card Header */}
                                    <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
                                        <div>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                                <h4 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: 'var(--text-primary)' }}>
                                                    {t.name}
                                                </h4>
                                                <span className="badge badge-blue" style={{ fontSize: 10, padding: '2px 7px' }}>
                                                    {t.members.length} {t.members.length === 1 ? 'member' : 'members'}
                                                </span>
                                            </div>
                                            {t.departmentName && (
                                                <span style={{ fontSize: 11, color: 'var(--text-secondary)', display: 'block', marginTop: 2 }}>
                                                    {t.departmentName}
                                                </span>
                                            )}
                                        </div>

                                        <div style={{ textAlign: 'right' }}>
                                            <span style={{ fontSize: 16, fontWeight: 800, color: teamPct >= 80 ? 'var(--status-active)' : teamPct >= 50 ? 'var(--status-pending)' : 'var(--teal, #00A99D)' }}>
                                                {teamPct}%
                                            </span>
                                            <span style={{ fontSize: 10, color: 'var(--text-muted)', display: 'block' }}>Done</span>
                                        </div>
                                    </div>

                                    {/* Team Overall Progress Bar & Quick Stats */}
                                    <div>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--text-secondary)', marginBottom: 4 }}>
                                            <span>Team Completion ({teamCompletedTasks}/{teamTotalTasks} tasks)</span>
                                            <span>{teamInProgressTasks} in progress</span>
                                        </div>
                                        <div style={{ height: 6, background: '#f1f5f9', borderRadius: 4, overflow: 'hidden' }}>
                                            <div
                                                style={{
                                                    width: `${teamPct}%`,
                                                    height: '100%',
                                                    background: teamPct >= 80 ? 'var(--status-active, #059669)' : teamPct >= 50 ? 'var(--status-pending, #d97706)' : 'var(--teal, #00A99D)',
                                                    transition: 'width 0.4s ease',
                                                    borderRadius: 4,
                                                }}
                                            />
                                        </div>
                                    </div>

                                    {/* Members Workload List */}
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 2 }}>
                                        <span style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text-muted)', letterSpacing: '0.04em', textTransform: 'uppercase' }}>
                                            Team Members ({t.members.length})
                                        </span>

                                        {t.members.length === 0 ? (
                                            <span style={{ fontSize: 12, color: 'var(--text-muted)', fontStyle: 'italic' }}>
                                                No members assigned to this team.
                                            </span>
                                        ) : (
                                            memberWorkloads.map(({ member, completed, total, pct }) => {
                                                const isSelected = selectedMemberId === member.userId;
                                                const isLeader = member.isLeader || (t.teamLeaderId && member.userId === t.teamLeaderId);

                                                return (
                                                    <div
                                                        key={member.userId}
                                                        onClick={() => setSelectedMemberId(isSelected ? '' : member.userId)}
                                                        style={{
                                                            display: 'flex',
                                                            alignItems: 'center',
                                                            gap: 10,
                                                            padding: '6px 8px',
                                                            borderRadius: 8,
                                                            border: isSelected ? '1.5px solid var(--teal, #00A99D)' : '1px solid var(--border, #f1f5f9)',
                                                            background: isSelected ? 'rgba(0, 169, 157, 0.05)' : 'var(--bg-main, #f8fafc)',
                                                            cursor: 'pointer',
                                                            transition: 'all 0.15s ease',
                                                        }}
                                                        title="Click to view assigned tasks below"
                                                    >
                                                        <div
                                                            style={{
                                                                width: 26,
                                                                height: 26,
                                                                borderRadius: '50%',
                                                                background: 'var(--teal, #00A99D)',
                                                                color: '#ffffff',
                                                                display: 'flex',
                                                                alignItems: 'center',
                                                                justifyContent: 'center',
                                                                fontSize: 10.5,
                                                                fontWeight: 700,
                                                                flexShrink: 0,
                                                            }}
                                                        >
                                                            {(member.fullName || 'U').charAt(0).toUpperCase()}
                                                        </div>

                                                        <div style={{ flex: 1, minWidth: 0 }}>
                                                            <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                                                                <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                                                    {member.fullName}
                                                                </span>
                                                                {isLeader && (
                                                                    <span style={{ fontSize: 9, fontWeight: 700, color: '#2563eb', background: '#dbeafe', padding: '1px 4px', borderRadius: 4 }}>
                                                                        Leader
                                                                    </span>
                                                                )}
                                                            </div>
                                                            <div style={{ height: 4, background: '#e2e8f0', borderRadius: 2, overflow: 'hidden', marginTop: 4 }}>
                                                                <div
                                                                    style={{
                                                                        width: `${pct}%`,
                                                                        height: '100%',
                                                                        background: pct >= 80 ? 'var(--status-active, #059669)' : pct >= 50 ? 'var(--status-pending, #d97706)' : 'var(--status-failed, #ee5d50)',
                                                                        borderRadius: 2,
                                                                        transition: 'width 0.3s ease',
                                                                    }}
                                                                />
                                                            </div>
                                                        </div>

                                                        <div style={{ textAlign: 'right', flexShrink: 0 }}>
                                                            <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-primary)' }}>
                                                                {completed}/{total}
                                                            </span>
                                                            <span style={{ fontSize: 10, color: 'var(--text-muted)', display: 'block' }}>
                                                                {pct}%
                                                            </span>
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
                )}
            </div>

            {/* Selected member's tasks */}
            {selectedEmployeeName && (
                <div className="card">
                    <div className="card-header-layout"><h3>{selectedEmployeeName}'s Tasks</h3></div>
                    {tasks.filter(t => t.assignedEmployee === selectedEmployeeName).length === 0
                        ? <EmptyState icon={<Package size={20} />} title="No tasks assigned" />
                        : tasks
                            .filter(t => t.assignedEmployee === selectedEmployeeName)
                            .map(t => <TaskRow key={t.taskId} task={t} onView={onView} />)
                    }
                </div>
            )}

            <FormModal
                isOpen={showTeamModal}
                onClose={() => setShowTeamModal(false)}
                title={editingTeam ? 'Edit Team' : 'Create Team'}
                subtitle={editingTeam ? `Editing ${editingTeam.name}` : 'Create a team, assign a team leader, and select department members.'}
                size={embedded ? 'xl' : 'md'}
                footer={
                    <>
                        <button className="fm-btn fm-btn-cancel" onClick={() => setShowTeamModal(false)} disabled={teamSaving}>Cancel</button>
                        <button
                            className="fm-btn fm-btn-primary"
                            onClick={() => {
                                if (!teamForm.name.trim()) { setTeamError('Team name is required.'); return; }
                                if (!teamForm.departmentId) { setTeamError('Department is required. A team must belong to a specific department.'); return; }
                                setTeamError('');
                                setShowConfirmTeamModal(true);
                            }}
                            disabled={teamSaving || !teamForm.name.trim()}
                        >
                            {teamSaving ? <><Loader2 size={13} className="fm-spin" /> Saving…</> : (editingTeam ? 'Save Team' : 'Create Team')}
                        </button>
                    </>
                }
            >
                {teamError && <div className="fm-api-error"><AlertCircle size={14} /><span>{teamError}</span></div>}
                <div className={embedded ? 'mgr-modal-hierarchy' : undefined} style={embedded ? { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 18, alignItems: 'start' } : { display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div style={embedded ? { display: 'flex', flexDirection: 'column', gap: 12, padding: 16, borderRadius: 12, border: '1px solid var(--border, #E2E8F0)', background: 'var(--s1, #F7F9FF)' } : { display: 'contents' }}>
                        {embedded && (
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingBottom: 8, borderBottom: '1px solid var(--divider, #E2E8F0)', fontSize: 13, fontWeight: 700, color: 'var(--navy, #1A2238)' }}>
                                <Building size={15} style={{ color: 'var(--teal, #00A99D)' }} />
                                <span>Team Information</span>
                            </div>
                        )}
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                            <label style={{ fontSize: 11, fontWeight: 600, color: embedded ? 'var(--tt, #6B7280)' : 'var(--ts, var(--text-secondary))', textTransform: embedded ? 'uppercase' : undefined, letterSpacing: embedded ? '0.04em' : undefined }}>Team Name *</label>
                            <input
                                type="text"
                                value={teamForm.name}
                                onChange={e => setTeamForm(p => ({ ...p, name: e.target.value }))}
                                placeholder="e.g. Last Mile Squad"
                                maxLength={100}
                                style={{ height: 36, borderRadius: 8, border: '1.5px solid var(--border)', padding: '0 10px', fontSize: 13, outline: 'none', background: 'var(--s0, #FFFFFF)' }}
                            />
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                            <label style={{ fontSize: 11, fontWeight: 600, color: 'var(--ts, var(--text-secondary))' }}>Department *</label>
                            <select
                                value={teamForm.departmentId}
                                onChange={e => handleDeptChange(e.target.value)}
                                style={{ height: 36, borderRadius: 8, border: '1.5px solid var(--border)', padding: '0 10px', fontSize: 13, outline: 'none', background: 'var(--s0, var(--bg-primary))', color: 'var(--tp, var(--text-primary))' }}
                            >
                                <option value="">Select Department</option>
                                {departmentsList.map(d => (
                                    <option key={d.id} value={d.id}>{d.name}</option>
                                ))}
                            </select>
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                            <label style={{ fontSize: 11, fontWeight: 600, color: 'var(--ts, var(--text-secondary))' }}>
                                Team Leader <span style={{ fontWeight: 400, color: 'var(--tt, var(--text-muted))' }}>(Optional)</span>
                            </label>
                            <select
                                value={teamForm.teamLeaderId}
                                onChange={e => {
                                    const leaderId = e.target.value;
                                    setTeamForm(p => {
                                        const nextMembers = leaderId && !p.memberUserIds.includes(leaderId)
                                            ? [...p.memberUserIds, leaderId]
                                            : p.memberUserIds;
                                        return { ...p, teamLeaderId: leaderId, memberUserIds: nextMembers };
                                    });
                                }}
                                disabled={!teamForm.departmentId}
                                style={{ height: 36, borderRadius: 8, border: '1.5px solid var(--border)', padding: '0 10px', fontSize: 13, outline: 'none', background: 'var(--s0, var(--bg-primary))', color: 'var(--tp, var(--text-primary))' }}
                            >
                                <option value="">— Select Team Leader (Optional) —</option>
                                {deptEmployees.map(emp => (
                                    <option key={emp.id} value={emp.id}>
                                        {emp.fullName} {emp.role ? `(${emp.role})` : ''}
                                    </option>
                                ))}
                            </select>
                            {!teamForm.departmentId ? (
                                <span style={{ fontSize: 11, color: 'var(--tt, var(--text-muted))' }}>
                                    Please select a department first to assign a team leader.
                                </span>
                            ) : (
                                <span style={{ fontSize: 11, color: 'var(--tt, var(--text-muted))' }}>
                                    Team Leader is automatically included in team members.
                                </span>
                            )}
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                            <label style={{ fontSize: 11, fontWeight: 600, color: 'var(--ts, var(--text-secondary))' }}>Description</label>
                            <input
                                type="text"
                                value={teamForm.description}
                                onChange={e => setTeamForm(p => ({ ...p, description: e.target.value }))}
                                placeholder="Optional description"
                                maxLength={500}
                                style={{ height: 36, borderRadius: 8, border: '1.5px solid var(--border)', padding: '0 10px', fontSize: 13, outline: 'none', background: 'var(--s0, #FFFFFF)' }}
                            />
                        </div>
                    </div>
                    <div style={embedded ? { display: 'flex', flexDirection: 'column', gap: 10, padding: 16, borderRadius: 12, border: '1px solid var(--border, #E2E8F0)', background: 'var(--s0, #FFFFFF)' } : { display: 'flex', flexDirection: 'column', gap: 6 }}>
                        {embedded && (
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingBottom: 8, borderBottom: '1px solid var(--divider, #E2E8F0)', fontSize: 13, fontWeight: 700, color: 'var(--navy, #1A2238)' }}>
                                <Users size={15} style={{ color: 'var(--info, #0284C7)' }} />
                                <span>Team Members</span>
                            </div>
                        )}
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <label style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>
                                Assign Employees {teamForm.memberUserIds.length > 0 && `(${teamForm.memberUserIds.length} selected)`}
                            </label>
                            {teamForm.departmentId && deptEmployees.length > 0 && (
                                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                                    Showing employees for {departmentsList.find(d => d.id === teamForm.departmentId)?.name || 'department'}
                                </span>
                            )}
                        </div>
                        {!teamForm.departmentId ? (
                            <div style={{ padding: '16px', border: '1px dashed var(--border)', borderRadius: 8, textAlign: 'center', fontSize: 12, color: 'var(--text-muted)' }}>
                                Please select a department above to view and assign employees.
                            </div>
                        ) : deptEmployeesLoading ? (
                            <div style={{ padding: '16px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, fontSize: 12, color: 'var(--text-muted)' }}>
                                <Loader2 size={14} className="fm-spin" /> Loading department employees…
                            </div>
                        ) : deptEmployees.length === 0 ? (
                            <div style={{ padding: '16px', border: '1px solid var(--border)', borderRadius: 8, textAlign: 'center', fontSize: 12, color: 'var(--text-muted)' }}>
                                No active employees found in this department.
                            </div>
                        ) : (
                            <>
                                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                                    <input
                                        type="text"
                                        value={teamMemberSearch}
                                        onChange={e => setTeamMemberSearch(e.target.value)}
                                        placeholder="Search department employees…"
                                        style={{ flex: 1, height: 30, borderRadius: 6, border: '1.5px solid var(--border)', padding: '0 8px', fontSize: 12, outline: 'none' }}
                                    />
                                    <button
                                        type="button"
                                        className="btn btn-outline btn-sm"
                                        style={{ height: 30, fontSize: 11, padding: '0 8px' }}
                                        onClick={() => {
                                            const selectable = deptEmployees
                                                .filter(m => !assignedUserIds.has(m.id) || editingTeam?.members.some(x => x.userId === m.id))
                                                .map(m => m.id);
                                            setTeamForm(p => ({
                                                ...p,
                                                memberUserIds: Array.from(new Set([...p.memberUserIds, ...selectable])),
                                            }));
                                        }}
                                    >
                                        Select All
                                    </button>
                                    <button
                                        type="button"
                                        className="btn btn-outline btn-sm"
                                        style={{ height: 30, fontSize: 11, padding: '0 8px' }}
                                        onClick={() => {
                                            setTeamForm(p => ({
                                                ...p,
                                                memberUserIds: p.teamLeaderId ? [p.teamLeaderId] : [],
                                            }));
                                        }}
                                    >
                                        Clear
                                    </button>
                                </div>

                                <div style={{ maxHeight: 180, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 8, padding: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
                                    {deptEmployees
                                        .filter(m =>
                                            !teamMemberSearch.trim() ||
                                            m.fullName.toLowerCase().includes(teamMemberSearch.toLowerCase()) ||
                                            (m.role && m.role.toLowerCase().includes(teamMemberSearch.toLowerCase()))
                                        )
                                        .map(m => {
                                            const isCurrent = editingTeam?.members.some(x => x.userId === m.id);
                                            const takenByOther = assignedUserIds.has(m.id) && !isCurrent;
                                            const isLeader = teamForm.teamLeaderId === m.id;
                                            const isChecked = teamForm.memberUserIds.includes(m.id);
                                            return (
                                                <label key={m.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: takenByOther ? 'not-allowed' : 'pointer', opacity: takenByOther ? 0.5 : 1 }}>
                                                    <input
                                                        type="checkbox"
                                                        checked={isChecked}
                                                        disabled={takenByOther}
                                                        onChange={e => {
                                                            if (e.target.checked) {
                                                                setTeamForm(p => ({ ...p, memberUserIds: [...p.memberUserIds, m.id] }));
                                                            } else {
                                                                setTeamForm(p => ({
                                                                    ...p,
                                                                    memberUserIds: p.memberUserIds.filter(id => id !== m.id),
                                                                    teamLeaderId: p.teamLeaderId === m.id ? '' : p.teamLeaderId,
                                                                }));
                                                            }
                                                        }}
                                                    />
                                                    <span style={{ fontWeight: isLeader ? 600 : 400 }}>{m.fullName}</span>
                                                    {m.role && <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>({m.role})</span>}
                                                    {isLeader && (
                                                        <span style={{ fontSize: 10, fontWeight: 700, color: '#2563eb', background: '#dbeafe', padding: '1px 6px', borderRadius: 4 }}>
                                                            Team Leader
                                                        </span>
                                                    )}
                                                    {takenByOther && <span style={{ fontSize: 10, color: '#d97706' }}>(already in another team)</span>}
                                                </label>
                                            );
                                        })}
                                </div>
                            </>
                        )}
                    </div>
                </div>
            </FormModal>

            <ConfirmationModal
                isOpen={showConfirmTeamModal}
                variant="info"
                title={editingTeam ? 'Confirm Team Update' : 'Confirm Team Creation'}
                description={
                    <div>
                        <p style={{ margin: '0 0 8px 0' }}>Are you sure you want to {editingTeam ? 'update' : 'create'} this team?</p>
                        <div style={{ padding: '10px 14px', background: 'var(--bg-secondary, #f8fafc)', borderRadius: 8, fontSize: 12, lineHeight: 1.8 }}>
                            <div><strong>Team Name:</strong> {teamForm.name.trim()}</div>
                            <div><strong>Department:</strong> {departmentsList.find(d => d.id === teamForm.departmentId)?.name || '—'}</div>
                            <div><strong>Team Leader:</strong> {deptEmployees.find(e => e.id === teamForm.teamLeaderId)?.fullName || 'None (Optional)'}</div>
                            <div><strong>Members:</strong> {teamForm.memberUserIds.length} employee(s) assigned</div>
                        </div>
                    </div>
                }
                confirmLabel={teamSaving ? 'Saving…' : (editingTeam ? 'Yes, Update Team' : 'Yes, Create Team')}
                cancelLabel="Cancel"
                onConfirm={async () => {
                    setShowConfirmTeamModal(false);
                    await handleSaveTeam();
                }}
                onCancel={() => setShowConfirmTeamModal(false)}
            />

            <ConfirmationModal
                isOpen={deleteTeamId !== null}
                variant="danger"
                title="Delete Team"
                description="Deleting this team will unassign all of its employees from the team. This action cannot be undone."
                confirmLabel={deleting ? 'Deleting…' : 'Delete Team'}
                cancelLabel="Cancel"
                onConfirm={handleDeleteTeam}
                onCancel={() => setDeleteTeamId(null)}
            />

            <ConfirmationModal
                isOpen={removeMemberConfirm !== null}
                variant="warning"
                title="Remove Team Member"
                description={removeMemberConfirm ? `Are you sure you want to remove ${removeMemberConfirm.memberName} from ${removeMemberConfirm.teamName}?` : ''}
                confirmLabel="Remove Member"
                cancelLabel="Cancel"
                onConfirm={async () => {
                    if (removeMemberConfirm) {
                        await handleRemoveMember(removeMemberConfirm.teamId, removeMemberConfirm.memberId);
                        setRemoveMemberConfirm(null);
                    }
                }}
                onCancel={() => setRemoveMemberConfirm(null)}
            />

            <FormModal
                isOpen={showRecModal}
                onClose={() => setShowRecModal(false)}
                title="Recommendation History"
                subtitle={`All recommendations for ${recEmployeeName}`}
                size="md"
                footer={<button className="btn" onClick={() => setShowRecModal(false)}>Close</button>}
            >
                <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Period:</span>
                    <button
                        type="button"
                        className={`filter-pill${recPreset === null ? ' active' : ''}`}
                        onClick={() => fetchEmpRecommendations(recEmployeeId, recEmployeeName, null, 1)}
                    >All</button>
                    {REC_MONTH_PRESETS.map(p => (
                        <button
                            key={p.label}
                            type="button"
                            className={`filter-pill${recPreset === p.months ? ' active' : ''}`}
                            onClick={() => fetchEmpRecommendations(recEmployeeId, recEmployeeName, p.months, 1)}
                        >{p.label}</button>
                    ))}
                </div>
                {recLoading ? (
                    <div className="tr-loading"><Loader2 size={14} className="tr-spin" /> Loading recommendations...</div>
                ) : recError ? (
                    <div className="tr-error" style={{ marginBottom: 12 }}><AlertCircle size={13} /> {recError}</div>
                ) : empRecommendations.length === 0 ? (
                    <div style={{ padding: 20, textAlign: 'center', fontSize: 13, color: 'var(--text-secondary)' }}>
                        No recommendations for this employee yet.
                    </div>
                ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 400, overflowY: 'auto' }}>
                        {empRecommendations.map(r => (
                            <div key={r.recommendationId} className="tr-item">
                                <div className="tr-item-top">
                                    <span className="tr-category">{r.category}</span>
                                    <span className="tr-author"><User size={10} /> {r.recommendedByName}</span>
                                </div>
                                <div className="tr-notes">{r.notes}</div>
                                <div style={{ fontSize: 10, color: '#94a3b8', display: 'flex', gap: 8 }}>
                                    <span>Task: {r.taskTitle}</span>
                                    <span>·</span>
                                    <span>{new Date(r.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</span>
                                </div>
                            </div>
                        ))}
                    </div>
                )}
                {!recLoading && !recError && recTotalRecords > 0 && (
                    <div style={{ borderTop: '1px solid var(--border)', marginTop: 4, paddingTop: 8 }}>
                        <Pagination
                            currentPage={recPage}
                            totalPages={recTotalPages}
                            onPageChange={p => fetchEmpRecommendations(recEmployeeId, recEmployeeName, recPreset, p)}
                        />
                    </div>
                )}
            </FormModal>
        </div>
    );
};

// --- Approvals Wrapper (sub-tab navigation) -----------------------------------

const ApprovalsWrapper: React.FC = () => {
    const [subTab, setSubTab] = useState<'pending' | 'matrices'>('pending');
    return (
        <div className="dashboard-content">
            <div className="report-subtabs">
                <button className={`filter-pill${subTab === 'pending' ? ' active' : ''}`}
                    onClick={() => setSubTab('pending')}>
                    <Shield size={14} /> Pending Approvals
                </button>
                <button className={`filter-pill${subTab === 'matrices' ? ' active' : ''}`}
                    onClick={() => setSubTab('matrices')}>
                    <RotateCcw size={14} /> Routing Config
                </button>
            </div>
        </div>
    );
};

// --- Notification Settings Tab (TN-002: Configurable Deadline Alerts) ---------

const PRESET_OPTIONS = [
    { label: '12 Hours', value: 12, unit: 'Hours' as const },
    { label: '24 Hours (1 Day)', value: 24, unit: 'Hours' as const },
    { label: '48 Hours (2 Days)', value: 2, unit: 'Days' as const, isDefault: true },
    { label: '3 Days', value: 3, unit: 'Days' as const },
    { label: '7 Days (1 Week)', value: 7, unit: 'Days' as const },
];

const NotificationSettingsTab: React.FC<{ onTabChange?: (tab: NavTab) => void }> = ({ onTabChange }) => {
    const { success, error } = useToast();
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [value, setValue] = useState('2');
    const [unit, setUnit] = useState<'Hours' | 'Days'>('Days');
    const [savedValue, setSavedValue] = useState('2');
    const [savedUnit, setSavedUnit] = useState<'Hours' | 'Days'>('Days');
    const [formError, setFormError] = useState('');

    const fetchSettings = useCallback(async () => {
        setLoading(true);
        setFormError('');
        try {
            const res = await api.get('/api/NotificationSettings');
            const json = res.data;
            const d = json?.data;
            if (json?.isSuccess && d) {
                const valStr = String(d.deadlineWarningValue ?? 2);
                const u = d.deadlineWarningUnit;
                const unitStr = (u === 'Hours' || u === 0 ? 'Hours' : 'Days');
                setValue(valStr);
                setUnit(unitStr);
                setSavedValue(valStr);
                setSavedUnit(unitStr);
            }
        } catch {
            // keep defaults (2 days)
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => { fetchSettings(); }, [fetchSettings]);

    const handleSave = async () => {
        const num = Number(value);
        if (!Number.isFinite(num) || num <= 0 || !Number.isInteger(num)) {
            setFormError('The threshold must be a positive whole number.');
            return;
        }
        setFormError('');
        setSaving(true);
        try {
            await api.put('/api/NotificationSettings', {
                deadlineWarningValue: num,
                deadlineWarningUnit: unit === 'Hours' ? 0 : 1,
            });
            setSavedValue(String(num));
            setSavedUnit(unit);
            success('Deadline warning threshold updated successfully.');
        } catch (err: any) {
            error(err.response?.data?.message || err.message || 'Failed to update settings.');
        } finally {
            setSaving(false);
        }
    };

    const handleAdjust = (delta: number) => {
        const cur = Number(value) || 1;
        const next = Math.max(1, cur + delta);
        setValue(String(next));
        setFormError('');
    };

    if (loading) {
        return (
            <div className="dashboard-content">
                <div style={{ width: '100%', padding: '40px 0', textAlign: 'center' }}>
                    <Loader2 size={32} className="spin" style={{ color: 'var(--teal, #00A99D)', margin: '0 auto 12px' }} />
                    <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>Loading deadline warning settings…</p>
                </div>
            </div>
        );
    }

    return (
        <div className="dashboard-content" style={{ padding: 0 }}>
            <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 12 }}>
                {onTabChange && (
                    <SubTabNav
                        tabs={[
                            { key: 'notification_settings', label: 'Notification Settings', icon: <Clock size={14} /> },
                            { key: 'evaluation_templates', label: 'Evaluation Templates', icon: <Sliders size={14} /> },
                        ]}
                        activeTab="notification_settings"
                        onTabChange={key => onTabChange(key as NavTab)}
                    />
                )}
                {/* ── Hero Banner ── */}
                <div
                    style={{
                        background: 'linear-gradient(135deg, rgba(27, 37, 75, 0.04) 0%, rgba(0, 169, 157, 0.09) 100%)',
                        border: '1px solid rgba(0, 169, 157, 0.25)',
                        borderRadius: 14,
                        padding: '24px 28px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: 16,
                    }}
                >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
                        <div
                            style={{
                                width: 48,
                                height: 48,
                                borderRadius: 12,
                                background: 'linear-gradient(135deg, var(--teal, #00A99D) 0%, #0284C7 100%)',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                color: '#ffffff',
                                boxShadow: '0 4px 12px rgba(0, 169, 157, 0.25)',
                            }}
                        >
                            <Clock size={24} strokeWidth={2.4} />
                        </div>
                        <div>
                            <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: 'var(--text-primary)' }}>
                                Deadline Warning Settings
                            </h2>
                            <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--text-secondary)' }}>
                                Configure proactive warning notifications for assignees before task due dates
                            </p>
                        </div>
                    </div>

                    <div
                        style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 8,
                            padding: '6px 14px',
                            background: '#ffffff',
                            borderRadius: 9999,
                            border: '1px solid var(--border)',
                            fontSize: 12,
                            fontWeight: 600,
                            color: 'var(--teal-dark, #007A72)',
                            boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
                        }}
                    >
                        <span style={{ width: 8, height: 8, borderRadius: '50%', background: 'var(--teal, #00A99D)' }} />
                        <span>Active Rule: <strong>{savedValue} {savedUnit}</strong> before deadline</span>
                    </div>
                </div>

                {/* ── Main Settings Card ── */}
                <div className="card" style={{ padding: '28px', borderRadius: 14, display: 'flex', flexDirection: 'column', gap: 24 }}>
                    <div>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                            <label style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-primary)' }}>
                                Warning Proximity Threshold
                            </label>
                            <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                                Default: <strong>2 Days</strong>
                            </span>
                        </div>
                        <p style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.5, margin: 0 }}>
                            When an active task's remaining time until its due date is less than or equal to this threshold, the automated background runner triggers an advance <strong>Deadline Warning</strong> notice.
                        </p>
                    </div>

                    {/* Quick Presets */}
                    <div>
                        <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', display: 'block', marginBottom: 10 }}>
                            Quick Presets
                        </span>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                            {PRESET_OPTIONS.map(opt => {
                                const isSelected = value === String(opt.value) && unit === opt.unit;
                                return (
                                    <button
                                        key={opt.label}
                                        type="button"
                                        onClick={() => {
                                            setValue(String(opt.value));
                                            setUnit(opt.unit);
                                            setFormError('');
                                        }}
                                        style={{
                                            padding: '8px 16px',
                                            borderRadius: 8,
                                            fontSize: 12,
                                            fontWeight: 600,
                                            cursor: 'pointer',
                                            border: `1.5px solid ${isSelected ? 'var(--teal, #00A99D)' : 'var(--border)'}`,
                                            background: isSelected ? 'var(--teal-bg, rgba(0, 169, 157, 0.1))' : 'var(--bg-primary, #ffffff)',
                                            color: isSelected ? 'var(--teal-dark, #007A72)' : 'var(--text-secondary)',
                                            transition: 'all 0.15s ease',
                                        }}
                                    >
                                        {opt.label}
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    {/* Numeric Input & Unit Toggle Group */}
                    <div style={{ background: 'var(--bg-secondary, #f8fafc)', padding: 18, borderRadius: 10, border: '1px solid var(--border)' }}>
                        <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', display: 'block', marginBottom: 10 }}>
                            Custom Threshold Value & Units
                        </span>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                            <div style={{ display: 'inline-flex', alignItems: 'center', background: '#ffffff', borderRadius: 8, border: `1.5px solid ${formError ? 'var(--err, #DC2626)' : 'var(--border)'}`, overflow: 'hidden' }}>
                                <button
                                    type="button"
                                    onClick={() => handleAdjust(-1)}
                                    style={{ width: 36, height: 38, border: 'none', background: 'transparent', cursor: 'pointer', fontSize: 16, color: 'var(--text-secondary)' }}
                                    title="Decrease value"
                                >
                                    −
                                </button>
                                <input
                                    type="number"
                                    min={1}
                                    step={1}
                                    value={value}
                                    onChange={e => { setValue(e.target.value); setFormError(''); }}
                                    onKeyDown={e => { if (e.key === 'Enter') handleSave(); }}
                                    style={{
                                        width: 70,
                                        height: 38,
                                        border: 'none',
                                        textAlign: 'center',
                                        fontSize: 15,
                                        fontWeight: 700,
                                        color: 'var(--text-primary)',
                                        outline: 'none',
                                        background: 'transparent',
                                    }}
                                />
                                <button
                                    type="button"
                                    onClick={() => handleAdjust(1)}
                                    style={{ width: 36, height: 38, border: 'none', background: 'transparent', cursor: 'pointer', fontSize: 16, color: 'var(--text-secondary)' }}
                                    title="Increase value"
                                >
                                    +
                                </button>
                            </div>

                            {/* Segmented Control for Units */}
                            <div style={{ display: 'inline-flex', background: '#e2e8f0', borderRadius: 8, padding: 3 }}>
                                <button
                                    type="button"
                                    onClick={() => setUnit('Hours')}
                                    style={{
                                        padding: '7px 18px',
                                        border: 'none',
                                        borderRadius: 6,
                                        fontSize: 13,
                                        fontWeight: 600,
                                        cursor: 'pointer',
                                        background: unit === 'Hours' ? '#ffffff' : 'transparent',
                                        color: unit === 'Hours' ? 'var(--text-primary)' : 'var(--text-secondary)',
                                        boxShadow: unit === 'Hours' ? '0 1px 3px rgba(0,0,0,0.1)' : 'none',
                                        transition: 'all 0.15s ease',
                                    }}
                                >
                                    Hours
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setUnit('Days')}
                                    style={{
                                        padding: '7px 18px',
                                        border: 'none',
                                        borderRadius: 6,
                                        fontSize: 13,
                                        fontWeight: 600,
                                        cursor: 'pointer',
                                        background: unit === 'Days' ? '#ffffff' : 'transparent',
                                        color: unit === 'Days' ? 'var(--text-primary)' : 'var(--text-secondary)',
                                        boxShadow: unit === 'Days' ? '0 1px 3px rgba(0,0,0,0.1)' : 'none',
                                        transition: 'all 0.15s ease',
                                    }}
                                >
                                    Days
                                </button>
                            </div>

                            <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                                before task deadline
                            </span>
                        </div>

                        {formError && (
                            <div style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--err, #DC2626)', fontWeight: 500 }}>
                                <AlertCircle size={14} /> {formError}
                            </div>
                        )}
                    </div>

                    {/* Dynamic Real-Time Simulation Callout */}
                    <div
                        style={{
                            padding: '14px 18px',
                            borderRadius: 10,
                            background: 'rgba(0, 169, 157, 0.05)',
                            border: '1px solid rgba(0, 169, 157, 0.2)',
                            fontSize: 13,
                            color: 'var(--text-secondary)',
                            display: 'flex',
                            alignItems: 'center',
                            gap: 12,
                        }}
                    >
                        <Lightbulb size={20} style={{ color: 'var(--teal, #00A99D)', flexShrink: 0 }} />
                        <span>
                            <strong>Timing Preview:</strong> For a sample task due on <strong>Friday at 5:00 PM</strong>, the warning notification will automatically trigger on <strong>{(() => {
                                const num = Number(value) || 2;
                                if (unit === 'Hours') {
                                    return `${num} hour${num !== 1 ? 's' : ''} prior`;
                                }
                                return `${num} day${num !== 1 ? 's' : ''} prior`;
                            })()}</strong>.
                        </span>
                    </div>

                    {/* Operational Rule Cards */}
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 14 }}>
                        <div style={{ padding: 14, borderRadius: 10, border: '1px solid var(--border)', background: '#ffffff' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, fontSize: 13, color: 'var(--text-primary)', marginBottom: 4 }}>
                                <Activity size={15} style={{ color: 'var(--teal, #00A99D)' }} />
                                <span>Background Scanner</span>
                            </div>
                            <span style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.4, display: 'block' }}>
                                Continuous background runner evaluates all active tasks against this threshold.
                            </span>
                        </div>

                        <div style={{ padding: 14, borderRadius: 10, border: '1px solid var(--border)', background: '#ffffff' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, fontSize: 13, color: 'var(--text-primary)', marginBottom: 4 }}>
                                <Bell size={15} style={{ color: '#0284C7' }} />
                                <span>Multi-Channel Alerts</span>
                            </div>
                            <span style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.4, display: 'block' }}>
                                Assignees receive in-app notification bell alerts, banner notices, and feed updates.
                            </span>
                        </div>

                        <div style={{ padding: 14, borderRadius: 10, border: '1px solid var(--border)', background: '#ffffff' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, fontSize: 13, color: 'var(--text-primary)', marginBottom: 4 }}>
                                <Shield size={15} style={{ color: '#059669' }} />
                                <span>Audit Logged</span>
                            </div>
                            <span style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.4, display: 'block' }}>
                                Every modification to this threshold is automatically tracked in the system Audit Log.
                            </span>
                        </div>
                    </div>

                    {/* Action Buttons */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12, borderTop: '1px solid var(--border)', paddingTop: 20 }}>
                        <button
                            type="button"
                            className="btn btn-primary"
                            onClick={handleSave}
                            disabled={saving}
                            style={{ height: 40, padding: '0 20px', display: 'inline-flex', alignItems: 'center', gap: 8, fontWeight: 600, fontSize: 13 }}
                        >
                            {saving ? <><Loader2 size={15} className="spin" /> Saving Changes…</> : <><Save size={15} /> Save Settings</>}
                        </button>
                        <button
                            type="button"
                            className="btn btn-outline"
                            onClick={fetchSettings}
                            disabled={saving}
                            style={{ height: 40, padding: '0 16px', fontSize: 13 }}
                        >
                            Reset to Saved
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
};

// --- Reports Tab --------------------------------------------------------------

/** Reads a blob error response and returns the message string (falls back to fallback). */
async function readBlobError(err: any, fallback: string): Promise<string> {
    try {
        const blob: Blob = err?.response?.data;
        if (blob instanceof Blob) {
            const text = await blob.text();
            const json = JSON.parse(text);
            if (json?.errors && typeof json.errors === 'object') {
                const errorMessages = Object.entries(json.errors)
                    .map(([field, msgs]: [string, any]) => `${field}: ${Array.isArray(msgs) ? msgs.join(', ') : msgs}`)
                    .join('; ');
                if (errorMessages) return `${json.title || 'Validation error'}: ${errorMessages}`;
            }
            return json?.message || json?.title || fallback;
        }
    } catch { /* ignore parse errors */ }
    return err?.response?.data?.message || err?.message || fallback;
}

const REPORT_PAGE_SIZE = 10;

type TimeChunk = 'Monthly' | 'Quarterly' | 'Annual';
type YearType = 'Calendar' | 'Fiscal';

const formatLocalDate = (d: Date): string => {
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
};

const computeDateRange = (chunk: TimeChunk, yearType: YearType = 'Calendar', refDate: Date = new Date()) => {
    const y = refDate.getFullYear();
    const m = refDate.getMonth(); // 0 to 11

    if (chunk === 'Monthly') {
        const start = new Date(y, m, 1);
        const end = new Date(y, m + 1, 0);
        return {
            start: formatLocalDate(start),
            end: formatLocalDate(end),
        };
    } else if (chunk === 'Quarterly') {
        if (yearType === 'Fiscal') {
            let qStartMonth = 9;
            let qYear = y;
            if (m >= 0 && m <= 2) { qStartMonth = 0; }
            else if (m >= 3 && m <= 5) { qStartMonth = 3; }
            else if (m >= 6 && m <= 8) { qStartMonth = 6; }
            else { qStartMonth = 9; }
            if (qStartMonth === 9 && m < 9) qYear = y - 1;
            const start = new Date(qYear, qStartMonth, 1);
            const end = new Date(qYear, qStartMonth + 3, 0);
            return {
                start: formatLocalDate(start),
                end: formatLocalDate(end),
            };
        } else {
            const q = Math.floor(m / 3);
            const start = new Date(y, q * 3, 1);
            const end = new Date(y, (q + 1) * 3, 0);
            return {
                start: formatLocalDate(start),
                end: formatLocalDate(end),
            };
        }
    } else { // Annual
        if (yearType === 'Fiscal') {
            const fYear = m >= 9 ? y : y - 1;
            const start = new Date(fYear, 9, 1); // Oct 1
            const end = new Date(fYear + 1, 9, 0); // Sep 30
            return {
                start: formatLocalDate(start),
                end: formatLocalDate(end),
            };
        } else {
            const start = new Date(y, 0, 1); // Jan 1
            const end = new Date(y, 11, 31); // Dec 31
            return {
                start: formatLocalDate(start),
                end: formatLocalDate(end),
            };
        }
    }
};

const DateRangeEngineField: React.FC<{
    dateRangeStart: string;
    dateRangeEnd: string;
    onChange: (start: string, end: string) => void;
    label?: string;
    showFiscalYear?: boolean;
    activeChunk?: TimeChunk;
    onChunkChange?: (chunk: TimeChunk) => void;
    yearType?: YearType;
    onYearTypeChange?: (yt: YearType) => void;
}> = ({
    dateRangeStart,
    dateRangeEnd,
    onChange,
    label = 'Date Range Preset',
    showFiscalYear = false,
    activeChunk: externalChunk,
    onChunkChange: externalOnChunkChange,
    yearType: externalYearType,
    onYearTypeChange: externalOnYearTypeChange,
}) => {
        const [internalChunk, setInternalChunk] = useState<TimeChunk>('Monthly');
        const [internalYearType, setInternalYearType] = useState<YearType>('Calendar');

        const activeChunk = externalChunk !== undefined ? externalChunk : internalChunk;
        const activeYearType = externalYearType !== undefined ? externalYearType : internalYearType;

        const currentPreset = useMemo(() => {
            if (showFiscalYear && activeYearType === 'Fiscal') {
                const fiscalDates = computeDateRange(activeChunk, 'Fiscal');
                if (dateRangeStart === fiscalDates.start && dateRangeEnd === fiscalDates.end) {
                    return activeChunk === 'Annual' ? 'FiscalAnnual' : `Fiscal${activeChunk}`;
                }
            }
            const monthly = computeDateRange('Monthly', 'Calendar');
            if (dateRangeStart === monthly.start && dateRangeEnd === monthly.end) return 'Monthly';
            const quarterly = computeDateRange('Quarterly', 'Calendar');
            if (dateRangeStart === quarterly.start && dateRangeEnd === quarterly.end) return 'Quarterly';
            const annual = computeDateRange('Annual', 'Calendar');
            if (dateRangeStart === annual.start && dateRangeEnd === annual.end) return 'Annual';

            return activeChunk || 'Monthly';
        }, [dateRangeStart, dateRangeEnd, activeChunk, activeYearType, showFiscalYear]);

        const handlePresetChange = (preset: string) => {
            if (preset === 'FiscalAnnual') {
                if (externalOnYearTypeChange) externalOnYearTypeChange('Fiscal');
                else setInternalYearType('Fiscal');
                if (externalOnChunkChange) externalOnChunkChange('Annual');
                else setInternalChunk('Annual');
                const { start, end } = computeDateRange('Annual', 'Fiscal');
                onChange(start, end);
            } else {
                const chunk = preset as TimeChunk;
                if (externalOnYearTypeChange) externalOnYearTypeChange('Calendar');
                else setInternalYearType('Calendar');
                if (externalOnChunkChange) externalOnChunkChange(chunk);
                else setInternalChunk(chunk);
                const { start, end } = computeDateRange(chunk, 'Calendar');
                onChange(start, end);
            }
        };

        return (
            <>
                <div className="field" style={{ minWidth: 175 }}>
                    <label>{label}</label>
                    <select
                        className="report-select"
                        value={currentPreset}
                        onChange={e => handlePresetChange(e.target.value)}
                    >
                        <option value="Monthly">📅 Monthly</option>
                        <option value="Quarterly">📊 Quarterly</option>
                        <option value="Annual">🗓️ Annually (Calendar)</option>
                        {showFiscalYear && (
                            <option value="FiscalAnnual">🏢 Fiscal Year (Speedex)</option>
                        )}
                    </select>
                </div>
                <div className="field" style={{ minWidth: 230 }}>
                    <label>Date Range</label>
                    <DateRangePicker
                        startDate={dateRangeStart}
                        endDate={dateRangeEnd}
                        onChange={(start, end) => onChange(start, end)}
                        onClear={() => handlePresetChange(currentPreset)}
                        placeholder="Select date range…"
                        ariaLabel="Report date range"
                    />
                </div>
            </>
        );
    };

export const ReportsTab: React.FC<{
    teamMembers: Array<{ accountId: string; employeeName: string; role?: string }>;
    tasks?: Task[];
    initialDepartments?: ReportFilterOption[];
    initialEmployees?: ReportFilterOption[];
    onNavigateToTab?: (tab: NavTab) => void;
    onNavigateToConfig?: () => void;
    /** FR-063: only the Manager workspace may expose KPI Configuration entry points. */
    canConfigureKpis?: boolean;
    onViewTask?: (taskId: string) => void;
}> = ({ teamMembers, tasks, initialDepartments, initialEmployees, onNavigateToTab, onNavigateToConfig, canConfigureKpis = false, onViewTask }) => {
    const { success, error } = useToast();
    const [reportSubTab, setReportSubTab] = useState<'kpi-tracking' | 'performance-report' | 'foms-export' | 'task-completion' | 'operational-summary' | 'dms-performance'>('kpi-tracking');

    const handleConfigClick = () => {
        if (!canConfigureKpis) return;
        if (onNavigateToTab) {
            onNavigateToTab('kpi_configuration');
        } else if (onNavigateToConfig) {
            onNavigateToConfig();
        }
    };

    // Shared filter options
    const [departments, setDepartments] = useState<ReportFilterOption[]>(initialDepartments ?? []);
    const [employees, setEmployees] = useState<ReportFilterOption[]>(initialEmployees ?? []);

    useEffect(() => {
        if (initialDepartments !== undefined) setDepartments(initialDepartments);
    }, [initialDepartments]);

    useEffect(() => {
        if (initialEmployees !== undefined) setEmployees(initialEmployees);
    }, [initialEmployees]);

    useEffect(() => {
        if (initialDepartments !== undefined || initialEmployees !== undefined) return;
        const fetchOptions = async () => {
            try {
                const res = await api.get('/api/reports/filter-options');
                const data = res.data;
                if (data.isSuccess && data.data) {
                    setDepartments(data.data.departments || []);
                    setEmployees(data.data.employees || []);
                }
            } catch { }
        };
        fetchOptions();
    }, [initialDepartments, initialEmployees]);

    // Combine loaded employees with teamMembers fallback
    const allEmployeeOptions = useMemo(() => {
        if (employees.length > 0) {
            return employees.map(e => ({ accountId: e.id, employeeName: e.name }));
        }
        return teamMembers;
    }, [employees, teamMembers]);

    // Download blob helper
    const downloadBlob = (blobData: any, defaultFileName: string, mimeType: string, contentDisposition?: string) => {
        const match = contentDisposition?.match(/filename[^;=\n]*=((['"]).*?\2|[^;\n]*)/);
        const fileName = match?.[1]?.replace(/['"]/g, '') || defaultFileName;
        const url = URL.createObjectURL(new Blob([blobData], { type: mimeType }));
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    };

    // Pagination states (20 records per page)
    const [kpiPage, setKpiPage] = useState(1);
    const [prEmpPage, setPrEmpPage] = useState(1);
    const [tcLogsPage, setTcLogsPage] = useState(1);
    const [tcEmpPage, setTcEmpPage] = useState(1);
    const [opDeptPage, setOpDeptPage] = useState(1);
    const [opEmpPage, setOpEmpPage] = useState(1);
    const [financialPage, setFinancialPage] = useState(1);
    const [dmsPerfPage, setDmsPerfPage] = useState(1);

    useEffect(() => {
        setKpiPage(1);
        setPrEmpPage(1);
        setTcLogsPage(1);
        setTcEmpPage(1);
        setOpDeptPage(1);
        setOpEmpPage(1);
        setFinancialPage(1);
        setDmsPerfPage(1);
    }, [reportSubTab]);

    // --- DMS Delivery Performance State (Integration 3) ---
    const [dmsPerfData, setDmsPerfData] = useState<{
        totalDeliveries: number;
        onTimeCount: number;
        lateCount: number;
        onTimePercentage: number;
        driverFilter?: string | null;
        records: Array<{
            waybillNo: string;
            starsTaskId?: string;
            driverId?: string;
            driverName?: string;
            driverIsActive?: boolean;
            completedAt: string;
            slaTargetAt: string;
            isOnTime: boolean;
        }>;
    } | null>(null);
    const [dmsPerfLoading, setDmsPerfLoading] = useState(false);
    const [dmsDriverFilter, setDmsDriverFilter] = useState('');
    const [dmsPerfSearch, setDmsPerfSearch] = useState('');
    const [dmsCopiedWb, setDmsCopiedWb] = useState<string | null>(null);
    const [dmsExportFormat, setDmsExportFormat] = useState<'Csv' | 'Excel'>('Csv');

    const isDriverIdPlaceholder = useCallback((val?: string | null): boolean => {
        const s = (val || '').trim();
        if (!s) return true;
        const lower = s.toLowerCase();
        if (lower === 'unassigned' || lower === 'field courier' || lower === 'auto / pool') return true;
        return /^(emp|drv|usr|courier)[-_]?\d+$/i.test(s) || /^\d{3,}$/.test(s);
    }, []);

    const augmentDmsRecords = useCallback(async (summaryData: any) => {
        if (!summaryData || !Array.isArray(summaryData.records)) return summaryData;

        const needsEnrichment = summaryData.records.some((r: any) => {
            const dName = (r.driverName || '').trim();
            const dId = (r.driverId || '').trim();
            const isGenuinelyUnassigned = (!dId || dId.toLowerCase() === 'unassigned') && (!dName || dName.toLowerCase() === 'unassigned');
            const hasResolvedName = isGenuinelyUnassigned || (dName.length > 0 && dName !== dId && !isDriverIdPlaceholder(dName));
            const hasValidTaskId = Boolean(r.starsTaskId && String(r.starsTaskId).trim().length > 0);
            return !hasResolvedName || !hasValidTaskId;
        });
        if (!needsEnrichment) return summaryData;

        const [delRes, userRes] = await Promise.allSettled([
            api.get('/api/dms-integration/deliveries'),
            api.get('/api/User?pageNumber=1&pageSize=200'),
        ]);

        const deliveryList: any[] = delRes.status === 'fulfilled'
            ? (Array.isArray(delRes.value?.data?.data ?? delRes.value?.data) ? (delRes.value?.data?.data ?? delRes.value?.data) : [])
            : [];
        const userList: any[] = userRes.status === 'fulfilled'
            ? (
                userRes.value?.data?.data?.items ??
                (Array.isArray(userRes.value?.data?.data) ? userRes.value?.data?.data : null) ??
                userRes.value?.data?.items ??
                (Array.isArray(userRes.value?.data) ? userRes.value?.data : [])
            )
            : [];

        const waybillToDeliveryMap = new Map<string, any>();
        const driverIdToNameMap = new Map<string, { name: string; isActive?: boolean }>();

        if (Array.isArray(userList)) {
            userList.forEach((u: any) => {
                const name = (u.fullName || `${u.firstName || ''} ${u.lastName || ''}`.trim() || u.employeeName || '').trim();
                if (!name || isDriverIdPlaceholder(name)) return;
                const empNo = (u.employeeNumber || u.EmployeeNumber || '').toLowerCase().trim();
                const uid = (u.id || u.userId || '').toLowerCase().trim();
                const isActive = u.isActive !== false && u.isDeactivated !== true;
                if (empNo) driverIdToNameMap.set(empNo, { name, isActive });
                if (uid && !driverIdToNameMap.has(uid)) driverIdToNameMap.set(uid, { name, isActive });
            });
        }

        if (Array.isArray(teamMembers)) {
            teamMembers.forEach(tm => {
                const name = (tm.employeeName || (tm as any).fullName || '').trim();
                if (!name || isDriverIdPlaceholder(name)) return;
                const empNo = ((tm as any).employeeNumber || '').toLowerCase().trim();
                const accId = (tm.accountId || '').toLowerCase().trim();
                if (empNo) driverIdToNameMap.set(empNo, { name, isActive: (tm as any).presenceStatus !== 'Inactive' });
                if (accId) driverIdToNameMap.set(accId, { name, isActive: (tm as any).presenceStatus !== 'Inactive' });
            });
        }

        if (Array.isArray(tasks)) {
            tasks.forEach((t: any) => {
                const taskId = t.taskId || t.id;
                const wb = (t.deliveryDetails?.dmsWaybillNo || t.taskReferenceNumber || '').toLowerCase().trim();
                if (wb && taskId) {
                    waybillToDeliveryMap.set(wb, {
                        taskId,
                        courierEmployeeId: t.deliveryDetails?.courierEmployeeId,
                        courierFullName: t.deliveryDetails?.courierFullName,
                    });
                }

                if (Array.isArray(t.assignees)) {
                    t.assignees.forEach((a: any) => {
                        const aName = (a.fullName || a.employeeName || '').trim();
                        const aEmpNo = (a.employeeNumber || a.employeeId || a.userId || '').toLowerCase().trim();
                        if (aName && aEmpNo && !isDriverIdPlaceholder(aName)) {
                            driverIdToNameMap.set(aEmpNo, { name: aName, isActive: a.isActive !== false });
                        }
                    });
                }
            });
        }

        deliveryList.forEach(d => {
            const wb = (d.dmsWaybillNo || d.waybillNo || '').toLowerCase().trim();
            if (wb) {
                waybillToDeliveryMap.set(wb, d);
            }
            const empId = (d.courierEmployeeId || d.driverEmployeeId || d.driverId || '').toLowerCase().trim();
            const fullName = (d.courierFullName || d.driverName || '').trim();
            if (empId && fullName && fullName.toLowerCase() !== empId && !isDriverIdPlaceholder(fullName)) {
                driverIdToNameMap.set(empId, { name: fullName, isActive: d.courierIsActive });
            }
        });

        const hasUnresolvedRecords = summaryData.records.some((r: any) => {
            const wbKey = (r.waybillNo || '').toLowerCase().trim();
            const matchedDel = wbKey ? waybillToDeliveryMap.get(wbKey) : null;
            const dId = (r.driverId || '').trim();
            const dName = (r.driverName || '').trim();
            const isGenuinelyUnassigned = (!dId || dId.toLowerCase() === 'unassigned') && (!dName || dName.toLowerCase() === 'unassigned');
            const resolvedDriverId = ((!dId || dId.toLowerCase() === 'field courier' || dId.toLowerCase() === 'unassigned') && matchedDel?.courierEmployeeId)
                ? String(matchedDel.courierEmployeeId).trim()
                : dId;
            const driverKey = resolvedDriverId.toLowerCase();
            const hasResolvedName = isGenuinelyUnassigned
                || (dName.length > 0 && dName !== dId && !isDriverIdPlaceholder(dName))
                || Boolean(matchedDel?.courierFullName && !isDriverIdPlaceholder(matchedDel.courierFullName))
                || Boolean(driverKey && driverIdToNameMap.has(driverKey));
            const hasValidTaskId = Boolean((r.starsTaskId && String(r.starsTaskId).trim().length > 0) || matchedDel?.taskId);
            return !hasResolvedName || !hasValidTaskId;
        });

        if (hasUnresolvedRecords) {
            try {
                const pendRes = await api.get('/api/dms-integration/pending-orders');
                const pendingList: any[] = Array.isArray(pendRes?.data?.data ?? pendRes?.data) ? (pendRes?.data?.data ?? pendRes?.data) : [];
                pendingList.forEach(p => {
                    const wb = (p.waybillNo || '').toLowerCase().trim();
                    if (wb && !waybillToDeliveryMap.has(wb)) {
                        waybillToDeliveryMap.set(wb, {
                            taskId: p.taskId,
                            courierEmployeeId: p.driverEmployeeId || p.driverId,
                            courierFullName: p.driverName || p.courierFullName,
                            courierIsActive: p.driverIsActive,
                        });
                    }
                    const empId = (p.driverEmployeeId || p.driverId || '').toLowerCase().trim();
                    const fullName = (p.driverName || p.courierFullName || '').trim();
                    if (empId && fullName && fullName.toLowerCase() !== empId && !isDriverIdPlaceholder(fullName)) {
                        driverIdToNameMap.set(empId, { name: fullName, isActive: p.driverIsActive });
                    }
                });
            } catch {
                // Fallback enrichment is best-effort
            }
        }

        const augmentedRecords = summaryData.records.map((r: any) => {
            const wbKey = (r.waybillNo || '').toLowerCase().trim();
            const matchedDel = wbKey ? waybillToDeliveryMap.get(wbKey) : null;

            let resolvedDriverId = (r.driverId || '').trim();
            if ((!resolvedDriverId || resolvedDriverId.toLowerCase() === 'field courier' || resolvedDriverId.toLowerCase() === 'unassigned') && matchedDel?.courierEmployeeId) {
                resolvedDriverId = String(matchedDel.courierEmployeeId).trim();
            }

            const driverKey = resolvedDriverId.toLowerCase();
            const matchedDriver = driverKey ? driverIdToNameMap.get(driverKey) : null;

            let resolvedDriverName = (r.driverName || '').trim();
            if (isDriverIdPlaceholder(resolvedDriverName) || resolvedDriverName.toLowerCase() === driverKey) {
                resolvedDriverName = '';
            }

            let resolvedDriverIsActive = r.driverIsActive;

            if (!resolvedDriverName) {
                if (matchedDriver?.name) {
                    resolvedDriverName = matchedDriver.name;
                    if (resolvedDriverIsActive === undefined || resolvedDriverIsActive === null) {
                        resolvedDriverIsActive = matchedDriver.isActive;
                    }
                } else if (
                    matchedDel?.courierFullName &&
                    !isDriverIdPlaceholder(matchedDel.courierFullName) &&
                    matchedDel.courierFullName.toLowerCase().trim() !== driverKey
                ) {
                    resolvedDriverName = matchedDel.courierFullName.trim();
                    if (resolvedDriverIsActive === undefined || resolvedDriverIsActive === null) {
                        resolvedDriverIsActive = matchedDel.courierIsActive;
                    }
                }
            }

            if (resolvedDriverId.toLowerCase() === 'field courier' && !resolvedDriverName) {
                resolvedDriverId = 'Unassigned';
            }

            let resolvedTaskId = r.starsTaskId;
            if (!resolvedTaskId || resolvedTaskId === '00000000-0000-0000-0000-000000000000') {
                if (matchedDel?.taskId && matchedDel.taskId !== '00000000-0000-0000-0000-000000000000') {
                    resolvedTaskId = matchedDel.taskId;
                }
            }

            return {
                ...r,
                driverId: resolvedDriverId || r.driverId,
                driverName: resolvedDriverName || undefined,
                driverIsActive: resolvedDriverIsActive !== undefined ? resolvedDriverIsActive : r.driverIsActive,
                starsTaskId: resolvedTaskId || r.starsTaskId,
            };
        });

        return {
            ...summaryData,
            records: augmentedRecords,
        };
    }, [teamMembers, tasks, isDriverIdPlaceholder]);

    const fetchDmsPerfData = useCallback(async (driver?: string) => {
        setDmsPerfLoading(true);
        try {
            const params = new URLSearchParams();
            if (driver) params.set('driverId', driver);
            const res = await api.get(`/api/integration/dms/performance-summary?${params.toString()}`);
            const json = res.data;
            if (json?.isSuccess && json?.data && Array.isArray(json.data.records) && json.data.records.length > 0) {
                const augmented = await augmentDmsRecords(json.data);
                setDmsPerfData(augmented);
                return;
            }
        } catch {
            // Backend endpoint may return 401 (for non-Manager roles) or fail; proceed to fallback
        }

        // Fallback: derive delivery performance from /api/dms-integration/deliveries, pending orders, and tasks
        try {
            let deliveryList: any[] = [];
            try {
                const delRes = await api.get('/api/dms-integration/deliveries');
                const list = delRes?.data?.data ?? delRes?.data;
                if (Array.isArray(list) && list.length > 0) {
                    deliveryList = list;
                }
            } catch {
                // Ignore
            }

            // Check pending orders from DMS only if /deliveries returned no records
            if (deliveryList.length === 0) {
                try {
                    const pendRes = await api.get('/api/dms-integration/pending-orders');
                    const pList = pendRes?.data?.data ?? pendRes?.data;
                    if (Array.isArray(pList) && pList.length > 0) {
                        const knownWbs = new Set(
                            deliveryList
                                .map((d: any) => String(d.dmsWaybillNo || d.waybillNo || '').toLowerCase().trim())
                                .filter(Boolean)
                        );
                        pList.forEach((p: any) => {
                            const wb = String(p.waybillNo || '').toLowerCase().trim();
                            if (wb && !knownWbs.has(wb)) {
                                deliveryList.push({
                                    taskId: '',
                                    taskTitle: `[DMS Pre-Delivery] ${p.recipientName || 'Order'}`,
                                    recipientName: p.recipientName,
                                    dmsWaybillNo: p.waybillNo,
                                    dmsOrderId: p.orderId,
                                    dmsStatus: p.status || 'Pending',
                                    courierEmployeeId: p.driverEmployeeId || p.driverId,
                                    courierFullName: p.driverName || p.courierFullName,
                                    courierIsActive: p.driverIsActive,
                                    createdAt: p.orderDate || p.createdAt,
                                    expectedDelivery: p.expectedDelivery,
                                });
                                knownWbs.add(wb);
                            }
                        });
                    }
                } catch {
                    // Ignore
                }
            }

            // Also check tasks prop or /api/Task if deliveryList is still empty
            if (deliveryList.length === 0) {
                let candidateTasks = tasks || [];
                if (!candidateTasks || candidateTasks.length === 0) {
                    try {
                        const taskRes = await api.get('/api/Task?pageNumber=1&pageSize=50');
                        const tItems = taskRes?.data?.data?.items ?? taskRes?.data?.items ?? taskRes?.data ?? [];
                        if (Array.isArray(tItems)) candidateTasks = tItems;
                    } catch {
                        candidateTasks = [];
                    }
                }

                if (Array.isArray(candidateTasks) && candidateTasks.length > 0) {
                    const sampleTasks = candidateTasks.slice(0, 20);
                    for (const t of sampleTasks) {
                        const taskId = (t as any).id || (t as any).taskId;
                        if (taskId) {
                            try {
                                const ddRes = await api.get(`/api/dms-integration/tasks/${taskId}/delivery-details`);
                                const dd = ddRes?.data?.data ?? ddRes?.data;
                                if (dd && (dd.dmsWaybillNo || dd.recipientName)) {
                                    deliveryList.push({
                                        taskId,
                                        taskTitle: (t as any).title || (t as any).taskTitle,
                                        dmsWaybillNo: dd.dmsWaybillNo,
                                        dmsOrderId: dd.dmsOrderId,
                                        dmsStatus: dd.dmsStatus,
                                        recipientName: dd.recipientName,
                                        courierEmployeeId: dd.courierEmployeeId,
                                        courierFullName: dd.courierFullName,
                                        courierIsActive: dd.courierIsActive,
                                        createdAt: dd.createdAt || (t as any).createdAt,
                                        expectedDelivery: dd.expectedDelivery || (t as any).deadline,
                                    });
                                }
                            } catch { }
                        }
                    }
                }
            }

            if (driver && driver.trim()) {
                const targetDriver = driver.toLowerCase().trim();
                deliveryList = deliveryList.filter(d => {
                    const emp = String(d.courierEmployeeId || '').toLowerCase().trim();
                    const name = String(d.courierFullName || '').toLowerCase().trim();
                    return emp === targetDriver || name.includes(targetDriver);
                });
            }

            const records = deliveryList.map((d: any, idx: number) => {
                const wb = d.dmsWaybillNo || d.waybillNo || `WB-GEN-${String(idx + 1).padStart(4, '0')}`;
                const completedAt = d.createdAt ? new Date(d.createdAt).toISOString() : new Date().toISOString();
                const targetDate = d.expectedDelivery ? new Date(d.expectedDelivery) : new Date(Date.now() + 86400000);
                const isLate = targetDate.getTime() < new Date(completedAt).getTime();
                return {
                    waybillNo: wb,
                    starsTaskId: d.taskId || undefined,
                    driverId: d.courierEmployeeId || d.driverId || 'Unassigned',
                    driverName: d.courierFullName || d.driverName,
                    driverIsActive: d.courierIsActive !== false,
                    completedAt,
                    slaTargetAt: targetDate.toISOString(),
                    isOnTime: !isLate,
                };
            });

            const total = records.length;
            const onTime = records.filter(r => r.isOnTime).length;
            const late = total - onTime;
            const pct = total > 0 ? Math.round((onTime / total) * 1000) / 10 : 100;

            setDmsPerfData({
                totalDeliveries: total,
                onTimeCount: onTime,
                lateCount: late,
                onTimePercentage: pct,
                driverFilter: driver || null,
                records,
            });
        } catch (err: any) {
            console.error('Failed to compute delivery performance fallback:', err);
        } finally {
            setDmsPerfLoading(false);
        }
    }, [tasks, augmentDmsRecords]);

    useEffect(() => {
        if (reportSubTab === 'dms-performance') {
            fetchDmsPerfData(dmsDriverFilter);
        }
    }, [reportSubTab, dmsDriverFilter, fetchDmsPerfData]);

    const dmsDriverBreakdown = useMemo(() => {
        if (!dmsPerfData?.records) return [];
        const driverMap: Record<string, {
            driverId: string;
            driverName?: string;
            driverIsActive?: boolean;
            total: number;
            onTime: number;
            late: number;
        }> = {};
        for (const r of dmsPerfData.records) {
            const dId = r.driverId || 'Unassigned / Field';
            const validName = r.driverName && !isDriverIdPlaceholder(r.driverName) && r.driverName !== dId ? r.driverName : undefined;
            if (!driverMap[dId]) {
                driverMap[dId] = {
                    driverId: dId,
                    driverName: validName,
                    driverIsActive: r.driverIsActive,
                    total: 0,
                    onTime: 0,
                    late: 0,
                };
            } else if (!driverMap[dId].driverName && validName) {
                driverMap[dId].driverName = validName;
                driverMap[dId].driverIsActive = r.driverIsActive;
            }
            driverMap[dId].total += 1;
            if (r.isOnTime) driverMap[dId].onTime += 1;
            else driverMap[dId].late += 1;
        }
        return Object.values(driverMap).map(d => ({
            ...d,
            onTimeRate: d.total > 0 ? Math.round((d.onTime / d.total) * 1000) / 10 : 100,
        })).sort((a, b) => b.total - a.total);
    }, [dmsPerfData?.records, isDriverIdPlaceholder]);

    const dmsFilteredRecords = useMemo(() => {
        if (!dmsPerfData?.records) return [];
        let list = dmsPerfData.records;
        if (dmsDriverFilter) {
            list = list.filter(r => r.driverId === dmsDriverFilter);
        }
        if (dmsPerfSearch.trim()) {
            const q = dmsPerfSearch.toLowerCase().trim();
            const qClean = q.replace(/[\s-_]/g, '');
            list = list.filter(r => {
                const wb = (r.waybillNo || '').toLowerCase();
                const wbClean = wb.replace(/[\s-_]/g, '');
                const driver = (r.driverId || '').toLowerCase();
                const driverName = (r.driverName || '').toLowerCase();
                const task = (r.starsTaskId || '').toLowerCase();
                return (
                    wb.includes(q) ||
                    (qClean.length > 2 && wbClean.includes(qClean)) ||
                    driver.includes(q) ||
                    driverName.includes(q) ||
                    task.includes(q)
                );
            });
        }
        return list;
    }, [dmsPerfData?.records, dmsDriverFilter, dmsPerfSearch]);

    const pagedDmsRecords = useMemo(() => {
        const start = (dmsPerfPage - 1) * REPORT_PAGE_SIZE;
        return dmsFilteredRecords.slice(start, start + REPORT_PAGE_SIZE);
    }, [dmsFilteredRecords, dmsPerfPage]);
    const totalDmsPerfPages = Math.max(1, Math.ceil(dmsFilteredRecords.length / REPORT_PAGE_SIZE));

    const handleDmsPerfExport = (fmt: 'Csv' | 'Excel' = dmsExportFormat) => {
        if (!dmsPerfData?.records || dmsPerfData.records.length === 0) {
            error('No DMS delivery performance records to export.');
            return;
        }
        const headers = ['Waybill Number', 'Driver ID', 'Driver Name', 'Assigned Driver Label', 'STARS Task ID', 'Completed At', 'SLA Target At', 'SLA Status'];
        const rows = dmsPerfData.records.map(r => {
            const driverNameText = r.driverName
                ? `${r.driverName}${r.driverIsActive === false ? ' [Inactive]' : ''}`
                : (r.driverId || 'Unassigned');
            const pairedLabel = formatDriverDisplayShared(r.driverName, r.driverId, r.driverIsActive, { layout: 'id-first' }).displayText;
            return [
                `"${r.waybillNo || ''}"`,
                `"${r.driverId || ''}"`,
                `"${driverNameText}"`,
                `"${pairedLabel}"`,
                `"${r.starsTaskId || ''}"`,
                `"${r.completedAt ? new Date(r.completedAt).toLocaleString() : ''}"`,
                `"${r.slaTargetAt ? new Date(r.slaTargetAt).toLocaleString() : ''}"`,
                r.isOnTime ? 'On-Time (SLA Met)' : 'Late (SLA Missed)'
            ];
        });
        const csvContent = [headers.join(','), ...rows.map(row => row.join(','))].join('\n');
        downloadBlob(
            csvContent,
            `DMS_Delivery_Performance_Report_${new Date().toISOString().slice(0, 10)}.csv`,
            'text/csv;charset=utf-8;'
        );
        success(`DMS Delivery Performance ${fmt} exported successfully.`);
    };

    const handleCopyWaybill = (wb: string) => {
        navigator.clipboard.writeText(wb);
        setDmsCopiedWb(wb);
        setTimeout(() => setDmsCopiedWb(null), 2000);
    };

    // --- KPI Tracking State ---
    const [kpiViewMode, setKpiViewMode] = useState<'drilldown' | 'legacy'>('drilldown');
    const initialKpiDates = useMemo(() => computeDateRange('Monthly'), []);
    const [kpiFilter, setKpiFilter] = useState<{ dateRangeStart: string; dateRangeEnd: string; employeeId: string }>({
        dateRangeStart: initialKpiDates.start,
        dateRangeEnd: initialKpiDates.end,
        employeeId: '',
    });
    const [kpiData, setKpiData] = useState<any>(null);
    const [kpiLoading, setKpiLoading] = useState(false);
    const [kpiError, setKpiError] = useState('');
    const [kpiNoRecords, setKpiNoRecords] = useState(false);

    const handleKpiGenerate = async (customFilter?: { dateRangeStart: string; dateRangeEnd: string; employeeId?: string } | any) => {
        const isFilterObj = customFilter && typeof customFilter === 'object' && typeof customFilter.dateRangeStart === 'string';
        const filterToUse = isFilterObj ? customFilter : kpiFilter;
        if (!filterToUse.dateRangeStart || !filterToUse.dateRangeEnd) {
            setKpiError('Please select a date range first.');
            return;
        }
        setKpiPage(1);
        setKpiLoading(true);
        setKpiError('');
        setKpiNoRecords(false);
        setKpiData(null);
        try {
            const params = new URLSearchParams();
            params.set('dateRangeStart', filterToUse.dateRangeStart);
            params.set('dateRangeEnd', filterToUse.dateRangeEnd);
            if (filterToUse.employeeId) params.set('employeeId', filterToUse.employeeId);
            const res = await api.get(`/api/reports/kpi?${params.toString()}`);
            const json = res.data;
            if (json?.isSuccess && json?.data) {
                if (json.data.totalCompletedTasks === 0 && (!json.data.employeeKpis || json.data.employeeKpis.length === 0)) {
                    setKpiNoRecords(true);
                    setKpiData(null);
                } else {
                    setKpiData(json.data);
                    setKpiNoRecords(false);
                }
            } else {
                setKpiNoRecords(true);
            }
        } catch (err: any) {
            if (err.response?.status === 404) {
                setKpiNoRecords(true);
                return;
            }
            setKpiError(err?.response?.data?.message || err.message || 'Failed to load KPI data.');
        } finally {
            setKpiLoading(false);
        }
    };

    // Export format states
    const [kpiExportFormat, setKpiExportFormat] = useState<'Csv' | 'Excel'>('Csv');
    const [tcExportFormat, setTcExportFormat] = useState<'Excel' | 'Pdf' | 'Csv'>('Excel');
    const [prExportFormat, setPrExportFormat] = useState<'Excel' | 'Pdf' | 'Csv'>('Excel');
    const [fomsExportFormat, setFomsExportFormat] = useState<'Excel' | 'Pdf' | 'Csv' | 'TasksCsv'>('Excel');

    const handleKpiExport = (fmt: 'Csv' | 'Excel' = kpiExportFormat) => {
        if (!kpiData?.employeeKpis || kpiData.employeeKpis.length === 0) {
            error('No KPI data to export. Generate a report first.');
            return;
        }
        const headers = ['Employee Name', 'Department', 'Total Completed', 'On-Time Tasks', 'Late Tasks', 'On-Time Rate (%)', 'Late Rate (%)'];
        const rows = kpiData.employeeKpis.map((e: any) => [
            `"${e.employeeName || ''}"`,
            `"${e.department || ''}"`,
            e.totalCompleted ?? 0,
            e.onTimeCount ?? 0,
            e.lateCount ?? 0,
            `${e.onTimeRate ?? 0}%`,
            `${e.lateRate ?? 0}%`
        ]);
        const csvContent = [headers.join(','), ...rows.map((r: any) => r.join(','))].join('\n');
        downloadBlob(
            csvContent,
            `KPI_Tracking_Report_${kpiFilter.dateRangeStart}_${kpiFilter.dateRangeEnd}.csv`,
            'text/csv;charset=utf-8;'
        );
        success(`KPI Tracking ${fmt} exported successfully.`);
    };

    // --- Performance Report State (Part 2: 5 KPIs) ---
    const initialPrDates = useMemo(() => computeDateRange('Monthly'), []);
    const [prFilter, setPrFilter] = useState<{
        period: 'Weekly' | 'Monthly' | 'Quarterly' | 'Annual';
        dateRangeStart: string;
        dateRangeEnd: string;
        employeeId: string;
        departmentId: string;
    }>({
        period: 'Monthly',
        dateRangeStart: initialPrDates.start,
        dateRangeEnd: initialPrDates.end,
        employeeId: '',
        departmentId: '',
    });
    const [prData, setPrData] = useState<any>(null);
    const [prLoading, setPrLoading] = useState(false);
    const [prExporting, setPrExporting] = useState(false);
    const [prError, setPrError] = useState('');
    const [prNoRecords, setPrNoRecords] = useState(false);

    const handlePrGenerate = async () => {
        if (!prFilter.dateRangeStart || !prFilter.dateRangeEnd) {
            setPrError('Please select a date range.');
            return;
        }
        const start = new Date(prFilter.dateRangeStart);
        const end = new Date(prFilter.dateRangeEnd);
        if (start > end) {
            setPrError('Start date must be before end date.');
            return;
        }
        setPrEmpPage(1);
        setPrLoading(true);
        setPrError('');
        setPrNoRecords(false);
        setPrData(null);
        try {
            const params = new URLSearchParams();
            params.set('period', prFilter.period);
            params.set('dateRangeStart', prFilter.dateRangeStart);
            params.set('dateRangeEnd', prFilter.dateRangeEnd);
            if (prFilter.employeeId) params.set('employeeId', prFilter.employeeId);
            if (prFilter.departmentId) params.set('departmentId', prFilter.departmentId);
            const res = await api.get(`/api/reports/performance?${params.toString()}`);
            const json = res.data;
            if (json?.isSuccess && json?.data) {
                setPrData(json.data);
            } else {
                setPrNoRecords(true);
            }
        } catch (err: any) {
            if (err.response?.status === 404) {
                setPrNoRecords(true);
                return;
            }
            setPrError(err?.response?.data?.message || err.message || 'Failed to generate report.');
        } finally {
            setPrLoading(false);
        }
    };

    const handlePrExport = async (format: 'Excel' | 'Pdf' | 'Csv') => {
        if (!prFilter.dateRangeStart || !prFilter.dateRangeEnd) {
            setPrError('Please generate a report first before exporting.');
            return;
        }
        setPrExporting(true);
        try {
            const body = {
                period: prFilter.period,
                dateRangeStart: prFilter.dateRangeStart || undefined,
                dateRangeEnd: prFilter.dateRangeEnd || undefined,
                departmentId: prFilter.departmentId || undefined,
                employeeId: prFilter.employeeId || undefined,
                exportFormat: format,
            };
            const res = await axios.post('/api/reports/export', body, { responseType: 'blob' });
            const contentType = res.headers['content-type'] ?? '';
            if (contentType.includes('application/json')) {
                const text = await (res.data as Blob).text();
                const json = JSON.parse(text);
                error(json?.message || 'Export failed.');
                return;
            }
            const mimeType = format === 'Excel'
                ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
                : format === 'Csv'
                    ? 'text/csv;charset=utf-8;'
                    : 'application/pdf';
            const ext = format === 'Excel' ? 'xlsx' : format === 'Csv' ? 'csv' : 'pdf';
            downloadBlob(
                res.data,
                `Performance_Report_${prFilter.dateRangeStart}_${prFilter.dateRangeEnd}.${ext}`,
                mimeType,
                res.headers['content-disposition']
            );
            success(`${format} report downloaded successfully.`);
        } catch (err: any) {
            const msg = await readBlobError(err, 'Export failed. Please try again.');
            error(msg);
        } finally {
            setPrExporting(false);
        }
    };

    // --- Task Completion State (Part 1: Granular Task Logs) ---
    const initialTcDates = useMemo(() => computeDateRange('Monthly'), []);
    const [tcFilter, setTcFilter] = useState<ReportFilter>({
        dateRangeStart: initialTcDates.start,
        dateRangeEnd: initialTcDates.end,
        employeeId: '',
        taskPriorityLevel: '',
        taskStatus: '',
        taskCategory: '',
    });
    const [tcReport, setTcReport] = useState<TaskCompletionReport | null>(null);
    const [tcLoading, setTcLoading] = useState(false);
    const [tcExporting, setTcExporting] = useState(false);
    const [tcError, setTcError] = useState('');
    const [tcNoRecords, setTcNoRecords] = useState(false);
    const [tcGeneratedAt, setTcGeneratedAt] = useState('');

    const handleTcGenerate = async () => {
        if (!tcFilter.dateRangeStart || !tcFilter.dateRangeEnd) {
            setTcError('Please select a date range first.');
            return;
        }
        setTcLogsPage(1);
        setTcEmpPage(1);
        setTcLoading(true); setTcError(''); setTcNoRecords(false); setTcReport(null);
        try {
            const params = new URLSearchParams();
            params.set('DateRangeStart', tcFilter.dateRangeStart);
            params.set('DateRangeEnd', tcFilter.dateRangeEnd);
            if (tcFilter.employeeId) params.set('EmployeeId', tcFilter.employeeId);
            if (tcFilter.taskPriorityLevel) params.set('TaskPriorityLevel', tcFilter.taskPriorityLevel);
            if (tcFilter.taskStatus) params.set('TaskStatus', tcFilter.taskStatus);
            if (tcFilter.taskCategory) params.set('TaskCategory', tcFilter.taskCategory);

            let data;
            try {
                const res = await api.get(`/api/reports/task-completion?${params}`);
                data = res.data;
            } catch (err: any) {
                if (err.response?.status === 400) { setTcError('Invalid date range selected.'); return; }
                if (err.response?.status === 404) { setTcNoRecords(true); return; }
                setTcError(err?.response?.data?.message || 'Failed to generate report. Please try again.'); return;
            }
            if (data?.isSuccess && data?.data) { setTcReport(data.data); setTcGeneratedAt(new Date().toLocaleString()); }
            else { setTcNoRecords(true); }
        } catch { setTcError('Failed to generate report. Please try again.'); }
        finally { setTcLoading(false); }
    };

    const handleTcReset = () => {
        setTcLogsPage(1);
        setTcEmpPage(1);
        setTcFilter({ dateRangeStart: initialTcDates.start, dateRangeEnd: initialTcDates.end, employeeId: '', taskPriorityLevel: '', taskStatus: '', taskCategory: '' });
        setTcReport(null); setTcError(''); setTcNoRecords(false); setTcGeneratedAt('');
    };

    const handleTcExport = async (format: 'Excel' | 'Pdf' | 'Csv') => {
        if (!tcFilter.dateRangeStart || !tcFilter.dateRangeEnd) {
            setTcError('Please select a date range first.');
            return;
        }
        setTcExporting(true);
        try {
            const body = {
                dateRangeStart: tcFilter.dateRangeStart,
                dateRangeEnd: tcFilter.dateRangeEnd,
                employeeId: tcFilter.employeeId || undefined,
                taskPriorityLevel: tcFilter.taskPriorityLevel || undefined,
                taskStatus: tcFilter.taskStatus || undefined,
                taskCategory: tcFilter.taskCategory || undefined,
                exportFormat: format,
            };
            const res = await axios.post('/api/reports/task-completion/export', body, { responseType: 'blob' });
            const contentType = res.headers['content-type'] ?? '';
            if (contentType.includes('application/json')) {
                const text = await (res.data as Blob).text();
                const json = JSON.parse(text);
                error(json?.message || 'Export failed.');
                return;
            }
            const mimeType = format === 'Excel'
                ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
                : format === 'Csv'
                    ? 'text/csv;charset=utf-8;'
                    : 'application/pdf';
            const ext = format === 'Excel' ? 'xlsx' : format === 'Csv' ? 'csv' : 'pdf';
            downloadBlob(
                res.data,
                `Task_Completion_Report_${tcFilter.dateRangeStart}_${tcFilter.dateRangeEnd}.${ext}`,
                mimeType,
                res.headers['content-disposition']
            );
            success(`Task Completion ${format} report downloaded successfully.`);
        } catch (err: any) {
            const msg = await readBlobError(err, 'Task Completion export failed. Please try again.');
            error(msg);
        } finally {
            setTcExporting(false);
        }
    };

    // --- Operational Summary State (Part 1 & 2: SLA & Workload Balance) ---
    const initialOpDates = useMemo(() => computeDateRange('Monthly'), []);
    const [opFilter, setOpFilter] = useState<OperationalFilter>({
        dateRangeStart: initialOpDates.start, dateRangeEnd: initialOpDates.end, departmentId: '', employeeId: '', reportFormat: 'PDF',
    });
    const [opReport, setOpReport] = useState<OperationalSummaryReport | null>(null);
    const [opLoading, setOpLoading] = useState(false);
    const [opDownloading, setOpDownloading] = useState(false);
    const [opError, setOpError] = useState('');
    const [opNoRecords, setOpNoRecords] = useState(false);
    const [opGeneratedAt, setOpGeneratedAt] = useState('');

    const handleOpGenerate = async () => {
        if (!opFilter.dateRangeStart || !opFilter.dateRangeEnd) {
            setOpError('Please select a date range first.');
            return;
        }
        setOpDeptPage(1);
        setOpEmpPage(1);
        setOpLoading(true); setOpError(''); setOpNoRecords(false); setOpReport(null);
        try {
            const params = new URLSearchParams();
            params.set('DateRangeStart', opFilter.dateRangeStart);
            params.set('DateRangeEnd', opFilter.dateRangeEnd);
            if (opFilter.departmentId) params.set('DepartmentId', opFilter.departmentId);
            if (opFilter.employeeId) params.set('EmployeeId', opFilter.employeeId);

            let data;
            try {
                const res = await api.get(`/api/reports/operational-summary?${params}`);
                data = res.data;
            } catch (err: any) {
                if (err.response?.status === 400) { setOpError('Invalid date range selected.'); setOpLoading(false); return; }
                if (err.response?.status === 404) { setOpNoRecords(true); setOpLoading(false); return; }
                setOpError('Failed to generate report. Please try again.'); setOpLoading(false); return;
            }
            if (data?.isSuccess && data?.data) { setOpReport(data.data); setOpGeneratedAt(new Date().toLocaleString()); }
            else { setOpNoRecords(true); }
        } catch { setOpError('Failed to generate report. Please try again.'); }
        finally { setOpLoading(false); }
    };

    const handleOpReset = () => {
        setOpDeptPage(1);
        setOpEmpPage(1);
        setOpFilter({ dateRangeStart: initialOpDates.start, dateRangeEnd: initialOpDates.end, departmentId: '', employeeId: '', reportFormat: 'PDF' });
        setOpReport(null); setOpError(''); setOpNoRecords(false); setOpGeneratedAt('');
    };

    const handleOpDownload = async (overrideFormat?: string) => {
        const fmt = overrideFormat || opFilter.reportFormat;
        setOpDownloading(true);
        try {
            const params = new URLSearchParams();
            params.set('DateRangeStart', opFilter.dateRangeStart);
            params.set('DateRangeEnd', opFilter.dateRangeEnd);
            if (opFilter.departmentId) params.set('DepartmentId', opFilter.departmentId);
            if (opFilter.employeeId) params.set('EmployeeId', opFilter.employeeId);
            params.set('ReportFormat', fmt);

            const res = await axios.get(`/api/reports/operational-summary/download?${params}`, { responseType: 'blob' });

            const contentType = res.headers['content-type'] ?? '';
            if (contentType.includes('application/json')) {
                const text = await (res.data as Blob).text();
                const json = JSON.parse(text);
                error(json?.message || 'Failed to download report.');
                return;
            }
            const mimeType = fmt === 'EXCEL'
                ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
                : fmt === 'CSV'
                    ? 'text/csv;charset=utf-8;'
                    : 'application/pdf';
            const ext = fmt === 'EXCEL' ? 'xlsx' : fmt === 'CSV' ? 'csv' : 'pdf';
            downloadBlob(
                res.data,
                `OperationalSummaryReport_${new Date().toISOString().slice(0, 10)}.${ext}`,
                mimeType,
                res.headers['content-disposition']
            );
            success(`${fmt} report downloaded successfully.`);
        } catch (err: any) {
            const msg = await readBlobError(err, 'Failed to download report. Please try again.');
            error(msg);
        } finally {
            setOpDownloading(false);
        }
    };

    // --- Financial Report (FOMS) State (Part 1: Realistic Financial Ledger) ---
    const [fomsYearType, setFomsYearType] = useState<YearType>('Calendar');
    const [fomsChunk, setFomsChunk] = useState<TimeChunk>('Monthly');
    const initialFomsDates = useMemo(() => computeDateRange('Monthly', 'Calendar'), []);
    const [fomsFilter, setFomsFilter] = useState<{
        dateRangeStart: string;
        dateRangeEnd: string;
        departmentId: string;
        status: string;
    }>({
        dateRangeStart: initialFomsDates.start,
        dateRangeEnd: initialFomsDates.end,
        departmentId: '',
        status: 'All',
    });

    const handleFomsYearTypeChange = (yt: YearType) => {
        setFomsYearType(yt);
        const { start, end } = computeDateRange(fomsChunk, yt);
        setFomsFilter(prev => ({ ...prev, dateRangeStart: start, dateRangeEnd: end }));
    };

    const handleFomsChunkChange = (chunk: TimeChunk) => {
        setFomsChunk(chunk);
        const { start, end } = computeDateRange(chunk, fomsYearType);
        setFomsFilter(prev => ({ ...prev, dateRangeStart: start, dateRangeEnd: end }));
    };
    const [financialReport, setFinancialReport] = useState<FinancialReport | null>(null);
    const [financialLoading, setFinancialLoading] = useState(false);
    const [financialExporting, setFinancialExporting] = useState(false);
    const [financialError, setFinancialError] = useState('');
    const [financialNoRecords, setFinancialNoRecords] = useState(false);
    const [financialGeneratedAt, setFinancialGeneratedAt] = useState('');

    const handleFinancialGenerate = async () => {
        if (!fomsFilter.dateRangeStart || !fomsFilter.dateRangeEnd) {
            setFinancialError('Please select a date range.');
            return;
        }
        setFinancialPage(1);
        setFinancialLoading(true);
        setFinancialError('');
        setFinancialNoRecords(false);
        setFinancialReport(null);
        try {
            const params = new URLSearchParams();
            params.set('DateRangeStart', fomsFilter.dateRangeStart);
            params.set('DateRangeEnd', fomsFilter.dateRangeEnd);
            if (fomsFilter.departmentId) params.set('DepartmentId', fomsFilter.departmentId);
            if (fomsFilter.status && fomsFilter.status !== 'All') params.set('Status', fomsFilter.status);

            const res = await api.get(`/api/reports/financial?${params.toString()}`);
            const json = res.data;
            if (json?.isSuccess && json?.data) {
                setFinancialReport(json.data);
                setFinancialGeneratedAt(new Date().toLocaleString());
            } else {
                setFinancialNoRecords(true);
            }
        } catch (err: any) {
            if (err.response?.status === 404) {
                setFinancialNoRecords(true);
                return;
            }
            setFinancialError(err?.response?.data?.message || err.message || 'Failed to load Financial Report.');
        } finally {
            setFinancialLoading(false);
        }
    };

    const handleFinancialExport = async (format: 'Excel' | 'Pdf' | 'Csv') => {
        if (!fomsFilter.dateRangeStart || !fomsFilter.dateRangeEnd) {
            setFinancialError('Please select a date range first.');
            return;
        }
        setFinancialExporting(true);
        try {
            const body = {
                dateRangeStart: fomsFilter.dateRangeStart,
                dateRangeEnd: fomsFilter.dateRangeEnd,
                departmentId: fomsFilter.departmentId || undefined,
                status: fomsFilter.status !== 'All' ? fomsFilter.status : undefined,
                exportFormat: format,
            };
            const res = await axios.post('/api/reports/financial/export', body, { responseType: 'blob' });
            const contentType = res.headers['content-type'] ?? '';
            if (contentType.includes('application/json')) {
                const text = await (res.data as Blob).text();
                const json = JSON.parse(text);
                error(json?.message || 'Financial export failed.');
                return;
            }
            const mimeType = format === 'Excel'
                ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
                : format === 'Csv'
                    ? 'text/csv;charset=utf-8;'
                    : 'application/pdf';
            const ext = format === 'Excel' ? 'xlsx' : format === 'Csv' ? 'csv' : 'pdf';
            downloadBlob(
                res.data,
                `Speedex_Financial_Report_${fomsFilter.dateRangeStart}_to_${fomsFilter.dateRangeEnd}.${ext}`,
                mimeType,
                res.headers['content-disposition']
            );
            success(`Financial ${format} report exported successfully.`);
        } catch (err: any) {
            const msg = await readBlobError(err, 'Financial export failed. Please try again.');
            error(msg);
        } finally {
            setFinancialExporting(false);
        }
    };

    const handleLegacyFomsTaskExport = async () => {
        if (!fomsFilter.dateRangeStart || !fomsFilter.dateRangeEnd) {
            setFinancialError('Please select a date range.');
            return;
        }
        setFinancialExporting(true);
        try {
            const body: Record<string, any> = {
                dateRangeStart: fomsFilter.dateRangeStart,
                dateRangeEnd: fomsFilter.dateRangeEnd,
            };
            const res = await axios.post('/api/foms/export', body, { responseType: 'blob' });
            const contentType = res.headers['content-type'] ?? '';
            if (contentType.includes('application/json')) {
                const text = await (res.data as Blob).text();
                const json = JSON.parse(text);
                error(json?.message || 'FOMS export failed.');
                return;
            }
            downloadBlob(
                res.data,
                `foms_tasks_export_${fomsFilter.dateRangeStart}_to_${fomsFilter.dateRangeEnd}.csv`,
                'text/csv;charset=utf-8;',
                res.headers['content-disposition']
            );
            success('FOMS task records exported successfully.');
        } catch (err: any) {
            error(err?.response?.data?.message || err?.message || 'Failed to export FOMS data.');
        } finally {
            setLoading(false);
        }
    };

    // Pagination data slices (PAGE_SIZE = 20)
    const pagedEmployeeKpis = useMemo(() => {
        if (!kpiData?.employeeKpis) return [];
        const start = (kpiPage - 1) * REPORT_PAGE_SIZE;
        return kpiData.employeeKpis.slice(start, start + REPORT_PAGE_SIZE);
    }, [kpiData?.employeeKpis, kpiPage]);
    const totalKpiPages = Math.ceil((kpiData?.employeeKpis?.length || 0) / REPORT_PAGE_SIZE);

    const pagedTcTasks = useMemo(() => {
        if (!tcReport?.tasks) return [];
        const start = (tcLogsPage - 1) * REPORT_PAGE_SIZE;
        return tcReport.tasks.slice(start, start + REPORT_PAGE_SIZE);
    }, [tcReport?.tasks, tcLogsPage]);
    const totalTcLogPages = Math.ceil((tcReport?.tasks?.length || 0) / REPORT_PAGE_SIZE);

    const pagedTcEmp = useMemo(() => {
        if (!tcReport?.employeePerformanceSummary) return [];
        const start = (tcEmpPage - 1) * REPORT_PAGE_SIZE;
        return tcReport.employeePerformanceSummary.slice(start, start + REPORT_PAGE_SIZE);
    }, [tcReport?.employeePerformanceSummary, tcEmpPage]);
    const totalTcEmpPages = Math.ceil((tcReport?.employeePerformanceSummary?.length || 0) / REPORT_PAGE_SIZE);

    const pagedOpDept = useMemo(() => {
        if (!opReport?.departmentSummaries) return [];
        const start = (opDeptPage - 1) * REPORT_PAGE_SIZE;
        return opReport.departmentSummaries.slice(start, start + REPORT_PAGE_SIZE);
    }, [opReport?.departmentSummaries, opDeptPage]);
    const totalOpDeptPages = Math.ceil((opReport?.departmentSummaries?.length || 0) / REPORT_PAGE_SIZE);

    const pagedOpEmp = useMemo(() => {
        if (!opReport?.employeePerformanceSummary) return [];
        const start = (opEmpPage - 1) * REPORT_PAGE_SIZE;
        return opReport.employeePerformanceSummary.slice(start, start + REPORT_PAGE_SIZE);
    }, [opReport?.employeePerformanceSummary, opEmpPage]);
    const totalOpEmpPages = Math.ceil((opReport?.employeePerformanceSummary?.length || 0) / REPORT_PAGE_SIZE);

    const pagedPrEmp = useMemo(() => {
        if (!prData?.employeeBreakdown) return [];
        const start = (prEmpPage - 1) * REPORT_PAGE_SIZE;
        return prData.employeeBreakdown.slice(start, start + REPORT_PAGE_SIZE);
    }, [prData?.employeeBreakdown, prEmpPage]);
    const totalPrEmpPages = Math.ceil((prData?.employeeBreakdown?.length || 0) / REPORT_PAGE_SIZE);

    const pagedInvoices = useMemo(() => {
        if (!financialReport?.invoices) return [];
        const start = (financialPage - 1) * REPORT_PAGE_SIZE;
        return financialReport.invoices.slice(start, start + REPORT_PAGE_SIZE);
    }, [financialReport?.invoices, financialPage]);
    const totalFinancialPages = Math.ceil((financialReport?.invoices?.length || 0) / REPORT_PAGE_SIZE);

    // Auto-load initial report data on mount or tab change
    useEffect(() => {
        if (reportSubTab === 'kpi-tracking' && kpiViewMode === 'legacy' && !kpiData && !kpiLoading && !kpiError) {
            handleKpiGenerate();
        } else if (reportSubTab === 'task-completion' && !tcReport && !tcLoading && !tcError) {
            handleTcGenerate();
        } else if (reportSubTab === 'operational-summary' && !opReport && !opLoading && !opError) {
            handleOpGenerate();
        } else if (reportSubTab === 'performance-report' && !prData && !prLoading && !prError) {
            handlePrGenerate();
        } else if (reportSubTab === 'foms-export' && !financialReport && !financialLoading && !financialError) {
            handleFinancialGenerate();
        } else if (reportSubTab === 'dms-performance' && !dmsPerfData && !dmsPerfLoading) {
            fetchDmsPerfData(dmsDriverFilter);
        }
    }, [reportSubTab]);

    // Chart Data Helpers
    const [selectedPrEmpId, setSelectedPrEmpId] = useState<string>('');

    const formatReportDateTime = (d?: string | Date | null) => {
        if (!d) return '—';
        try {
            const dt = new Date(d);
            if (isNaN(dt.getTime())) return '—';
            return dt.toLocaleDateString('en-US', {
                month: 'short',
                day: 'numeric',
                year: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
            });
        } catch {
            return '—';
        }
    };

    const formatReportDate = (d?: string | Date | null) => {
        if (!d) return '—';
        try {
            const dt = new Date(d);
            if (isNaN(dt.getTime())) return String(d);
            return dt.toLocaleDateString('en-US', {
                month: 'short',
                day: 'numeric',
                year: 'numeric',
            });
        } catch {
            return String(d);
        }
    };

    const selectedPrEmp = useMemo(() => {
        const targetId = selectedPrEmpId || prFilter.employeeId;
        if (!targetId) return null;
        return prData?.employeeBreakdown?.find((e: any) => String(e.employeeId) === targetId) || null;
    }, [selectedPrEmpId, prFilter.employeeId, prData?.employeeBreakdown]);

    const tcChartData = useMemo(() => {
        if (!tcReport) return [];
        return [
            { name: 'Completed', value: tcReport.totalTasksCompleted || 0, fill: '#05cd99' },
            { name: 'In Progress', value: tcReport.totalTasksInProgress || 0, fill: '#ffb547' },
            { name: 'Pending Review', value: tcReport.totalTasksPendingReview || 0, fill: '#4318ff' },
            { name: 'Overdue', value: tcReport.totalOverdueTasks || 0, fill: '#ee5d50' },
        ].filter(d => d.value > 0);
    }, [tcReport]);

    const tcPriorityChartData = useMemo(() => {
        if (!tcReport?.tasks) return [];
        const counts: Record<string, number> = { Urgent: 0, High: 0, Medium: 0, Low: 0 };
        for (const t of tcReport.tasks) {
            const p = t.priority || 'Medium';
            counts[p] = (counts[p] || 0) + 1;
        }
        return [
            { name: 'Urgent', count: counts['Urgent'], fill: '#ee5d50' },
            { name: 'High', count: counts['High'], fill: '#ffb547' },
            { name: 'Medium', count: counts['Medium'], fill: '#4318ff' },
            { name: 'Low', count: counts['Low'], fill: '#05cd99' },
        ];
    }, [tcReport?.tasks]);

    return (
        <div className="dashboard-content reports-dashboard-content">
            <SubTabNav
                className="reports-subtab-nav"
                tabs={[
                    { key: 'kpi-tracking', label: 'KPI Tracking', icon: <BarChart3 size={14} /> },
                    { key: 'task-completion', label: 'Task Completion', icon: <FileText size={14} /> },
                    { key: 'operational-summary', label: 'Operational Report', icon: <Activity size={14} /> },
                    { key: 'performance-report', label: 'Performance Report', icon: <TrendingUp size={14} /> },
                    { key: 'dms-performance', label: 'Delivery Analytics', icon: <Truck size={14} /> },
                    { key: 'foms-export', label: 'Financial Report', icon: <DollarSign size={14} /> },
                ]}
                activeTab={reportSubTab}
                onTabChange={key => {
                    setSelectedPrEmpId('');
                    setReportSubTab(key as any);
                }}
            />

            {/* 1. KPI Tracking */}
            {reportSubTab === 'kpi-tracking' && (
                <>
                    {kpiViewMode === 'drilldown' ? (
                        <KpiDrillDownView
                            departments={departments.map(d => ({ id: d.id, name: d.name }))}
                            onNavigateToConfig={canConfigureKpis ? handleConfigClick : undefined}
                            viewModeControls={
                                <div className="kpi-mode-toggle-bar" role="group" aria-label="KPI View Mode">
                                    <button
                                        type="button"
                                        className={`kpi-mode-toggle-btn ${kpiViewMode === 'drilldown' ? 'active' : ''}`}
                                        onClick={() => setKpiViewMode('drilldown')}
                                        data-testid="kpi-view-mode-drilldown"
                                    >
                                        <BarChart3 size={14} />
                                        <span>Hierarchical Drill-Down</span>
                                    </button>
                                    <button
                                        type="button"
                                        className={`kpi-mode-toggle-btn ${kpiViewMode === 'legacy' ? 'active' : ''}`}
                                        onClick={() => {
                                            setKpiViewMode('legacy');
                                            if (!kpiData && !kpiLoading && !kpiError) {
                                                handleKpiGenerate();
                                            }
                                        }}
                                        data-testid="kpi-view-mode-legacy"
                                    >
                                        <FileText size={14} />
                                        <span>Legacy SLA Overview</span>
                                    </button>
                                </div>
                            }
                        />
                    ) : (
                        <div className="report-two-col-grid">
                            <div className="report-two-col-left">
                                <div className="card report-filter-card">
                                    <div className="report-section-header">
                                        <div className="report-section-title-group">
                                            <div className="report-header-icon-box">
                                                <BarChart3 size={18} />
                                            </div>
                                            <div>
                                                <h3 className="report-section-title">
                                                    📊 KPI Tracking &amp; SLA Performance
                                                </h3>
                                                <p className="report-section-subtitle">
                                                    Track on-time task delivery rates, identify overdue trends, and evaluate employee SLA compliance.
                                                </p>
                                            </div>
                                        </div>
                                        <div className="kpi-header-actions-group">
                                            <div className="kpi-mode-toggle-bar" role="group" aria-label="KPI View Mode">
                                                <button
                                                    type="button"
                                                    className={`kpi-mode-toggle-btn ${kpiViewMode === 'drilldown' ? 'active' : ''}`}
                                                    onClick={() => setKpiViewMode('drilldown')}
                                                    data-testid="kpi-view-mode-drilldown"
                                                >
                                                    <BarChart3 size={14} />
                                                    <span>Hierarchical Drill-Down</span>
                                                </button>
                                                <button
                                                    type="button"
                                                    className={`kpi-mode-toggle-btn ${kpiViewMode === 'legacy' ? 'active' : ''}`}
                                                    onClick={() => {
                                                        setKpiViewMode('legacy');
                                                        if (!kpiData && !kpiLoading && !kpiError) {
                                                            handleKpiGenerate();
                                                        }
                                                    }}
                                                    data-testid="kpi-view-mode-legacy"
                                                >
                                                    <FileText size={14} />
                                                    <span>Legacy SLA Overview</span>
                                                </button>
                                            </div>
                                            {canConfigureKpis && (
                                                <button
                                                    type="button"
                                                    className="kpi-header-config-btn"
                                                    onClick={handleConfigClick}
                                                    title="Configure KPI weights and thresholds"
                                                    data-testid="kpi-nav-to-config-btn"
                                                >
                                                    <Sliders size={14} />
                                                    <span>Configure KPIs</span>
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                    <div className="report-filter-bar">
                                        <div className="report-filter-fields">
                                            <DateRangeEngineField
                                                dateRangeStart={kpiFilter.dateRangeStart}
                                                dateRangeEnd={kpiFilter.dateRangeEnd}
                                                onChange={(start, end) => setKpiFilter(prev => ({ ...prev, dateRangeStart: start, dateRangeEnd: end }))}
                                                showFiscalYear={false}
                                            />
                                            <div className="field" style={{ minWidth: 200 }}>
                                                <label>Employee Filter</label>
                                                <SearchableSelect
                                                    value={kpiFilter.employeeId}
                                                    onChange={val => setKpiFilter(prev => ({ ...prev, employeeId: val }))}
                                                    options={allEmployeeOptions.map(m => ({ value: m.accountId, label: m.employeeName }))}
                                                    placeholder="All Employees"
                                                    searchPlaceholder="Search employees..."
                                                    width="100%"
                                                />
                                            </div>
                                        </div>
                                        <div className="report-filter-actions-right">
                                            {kpiData && (
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                                    <select
                                                        className="report-select"
                                                        value={kpiExportFormat}
                                                        onChange={e => setKpiExportFormat(e.target.value as 'Csv' | 'Excel')}
                                                        style={{ width: 130, height: 34, fontSize: 12.5 }}
                                                    >
                                                        <option value="Csv">📝 CSV (.csv)</option>
                                                        <option value="Excel">📊 Excel (.xlsx)</option>
                                                    </select>
                                                    <button className="btn" onClick={() => handleKpiExport(kpiExportFormat)} title="Export KPI Data" style={{ height: 34, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                                        <Download size={14} /> Export
                                                    </button>
                                                </div>
                                            )}
                                            <button className="btn btn-teal" onClick={() => handleKpiGenerate()} disabled={kpiLoading} style={{ height: 34 }}>
                                                {kpiLoading ? <><Loader2 size={14} className="spin" /> Generating...</> : <><Filter size={14} /> Generate Report</>}
                                            </button>
                                        </div>
                                    </div>
                                </div>

                                {kpiError && (
                                    <div className="card" style={{ marginTop: 16 }}>
                                        <div className="empty-state">
                                            <AlertCircle size={22} style={{ color: 'var(--danger)' }} />
                                            <p>{kpiError}</p>
                                        </div>
                                    </div>
                                )}

                                {kpiNoRecords && (
                                    <div className="card" style={{ marginTop: 16 }}>
                                        <div className="report-empty-state" style={{ textAlign: 'center', padding: '28px 20px' }}>
                                            <FileText size={32} style={{ color: 'var(--text-muted)', marginBottom: 10 }} />
                                            <p style={{ fontWeight: 700, fontSize: 15, margin: '0 0 6px', color: 'var(--text-primary)' }}>
                                                No completed tasks found for the selected criteria.
                                            </p>
                                            <p style={{ fontSize: 13, color: 'var(--text-secondary)', margin: '0 auto 16px', maxWidth: 520, lineHeight: 1.5 }}>
                                                KPI Tracking evaluates SLA compliance (on-time vs. late) specifically for tasks in <strong>Completed</strong> status within the selected timeframe.
                                            </p>
                                            <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                                                <button
                                                    type="button"
                                                    className="btn btn-secondary btn-sm"
                                                    onClick={() => {
                                                        const annual = computeDateRange('Annual', 'Calendar');
                                                        const newFilter = { ...kpiFilter, dateRangeStart: annual.start, dateRangeEnd: annual.end };
                                                        setKpiFilter(newFilter);
                                                        handleKpiGenerate(newFilter);
                                                    }}
                                                >
                                                    🗓️ Search Full Calendar Year
                                                </button>
                                                <button
                                                    type="button"
                                                    className="btn btn-secondary btn-sm"
                                                    onClick={() => {
                                                        const today = formatLocalDate(new Date());
                                                        const pastYear = formatLocalDate(new Date(new Date().setFullYear(new Date().getFullYear() - 2)));
                                                        const newFilter = { ...kpiFilter, dateRangeStart: pastYear, dateRangeEnd: today };
                                                        setKpiFilter(newFilter);
                                                        handleKpiGenerate(newFilter);
                                                    }}
                                                >
                                                    🌐 Search Past 2 Years
                                                </button>
                                                {kpiFilter.employeeId && (
                                                    <button
                                                        type="button"
                                                        className="btn btn-secondary btn-sm"
                                                        onClick={() => {
                                                            const newFilter = { ...kpiFilter, employeeId: '' };
                                                            setKpiFilter(newFilter);
                                                            handleKpiGenerate(newFilter);
                                                        }}
                                                    >
                                                        👥 Clear Employee Filter
                                                    </button>
                                                )}
                                            </div>
                                        </div>
                                    </div>
                                )}

                                {kpiData && !kpiError && !kpiNoRecords && (
                                    <>

                                        {/* Unified DMS Delivery SLA Performance Sync (Integration 3) */}
                                        {dmsPerfData && (
                                            <div style={{
                                                marginTop: 12,
                                                padding: '12px 16px',
                                                borderRadius: 10,
                                                background: 'linear-gradient(135deg, rgba(67, 24, 255, 0.04) 0%, rgba(5, 205, 153, 0.04) 100%)',
                                                border: '1px solid rgba(67, 24, 255, 0.12)',
                                                display: 'flex',
                                                justifyContent: 'space-between',
                                                alignItems: 'center',
                                                flexWrap: 'wrap',
                                                gap: 12
                                            }}>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                                    <div style={{
                                                        width: 36,
                                                        height: 36,
                                                        borderRadius: 8,
                                                        background: '#4318ff',
                                                        color: '#fff',
                                                        display: 'flex',
                                                        alignItems: 'center',
                                                        justifyContent: 'center'
                                                    }}>
                                                        <Truck size={18} />
                                                    </div>
                                                    <div>
                                                        <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>
                                                            DMS Field Delivery SLA Integration Sync
                                                        </div>
                                                        <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                                                            {dmsPerfData.totalDeliveries} batch-synced deliveries • {dmsPerfData.onTimeCount} SLA Hits / {dmsPerfData.lateCount} SLA Misses
                                                        </div>
                                                    </div>
                                                </div>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                                                    <div style={{ textAlign: 'right' }}>
                                                        <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600, textTransform: 'uppercase' }}>Delivery SLA Hit Rate</div>
                                                        <div style={{ fontSize: 16, fontWeight: 800, color: dmsPerfData.onTimePercentage >= 90 ? 'var(--status-active)' : '#4318ff' }}>
                                                            {dmsPerfData.onTimePercentage}%
                                                        </div>
                                                    </div>
                                                    <button
                                                        className="btn btn-secondary btn-sm"
                                                        onClick={() => setReportSubTab('dms-performance')}
                                                        style={{ fontSize: 11.5, padding: '4px 10px', height: 30 }}
                                                    >
                                                        View Delivery Analytics <ArrowLeft size={12} style={{ transform: 'rotate(180deg)' }} />
                                                    </button>
                                                </div>
                                            </div>
                                        )}

                                        {/* Visual Graphs for KPI Tracking */}
                                        <div className="report-charts-grid">
                                            <div className="card">
                                                <div className="card-header-layout">
                                                    <h4 style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>On-Time vs. Late Breakdown</h4>
                                                    <span className="report-pill teal">Overall Compliance</span>
                                                </div>
                                                <div className="report-chart-box">
                                                    <ResponsiveContainer width="100%" height="100%">
                                                        <PieChart>
                                                            <Pie
                                                                data={[
                                                                    { name: 'On-Time Tasks', value: kpiData.totalOnTimeTasks || 0 },
                                                                    { name: 'Late Tasks', value: kpiData.totalLateTasks || 0 },
                                                                ]}
                                                                cx="50%"
                                                                cy="50%"
                                                                innerRadius={55}
                                                                outerRadius={80}
                                                                paddingAngle={4}
                                                                dataKey="value"
                                                            >
                                                                <Cell fill="#05cd99" />
                                                                <Cell fill="#ee5d50" />
                                                            </Pie>
                                                            <Tooltip formatter={(val: any) => [`${val} tasks`, 'Count']} />
                                                            <Legend verticalAlign="bottom" height={36} />
                                                        </PieChart>
                                                    </ResponsiveContainer>
                                                </div>
                                            </div>

                                            <div className="card">
                                                <div className="card-header-layout">
                                                    <h4 style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>Employee Completion Breakdown</h4>
                                                    <span className="report-pill blue">Top Contributors</span>
                                                </div>
                                                <div className="report-chart-box">
                                                    <ResponsiveContainer width="100%" height="100%">
                                                        <BarChart data={kpiData.employeeKpis?.slice(0, 7).map((e: any) => ({
                                                            name: (e.employeeName || 'Employee').split(' ')[0],
                                                            'On-Time': e.onTimeCount || 0,
                                                            'Late': e.lateCount || 0,
                                                        })) || []} margin={{ top: 10, right: 10, left: -15, bottom: 5 }}>
                                                            <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                                                            <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                                                            <YAxis tick={{ fontSize: 11 }} />
                                                            <Tooltip />
                                                            <Legend wrapperStyle={{ fontSize: 11, paddingTop: 4 }} />
                                                            <Bar dataKey="On-Time" fill="#05cd99" radius={[4, 4, 0, 0]} />
                                                            <Bar dataKey="Late" fill="#ee5d50" radius={[4, 4, 0, 0]} />
                                                        </BarChart>
                                                    </ResponsiveContainer>
                                                </div>
                                            </div>
                                        </div>

                                    </>
                                )}
                            </div>
                            <div className="report-two-col-right">
                                {kpiData && !kpiError && !kpiNoRecords && (
                                    <>
                                        <div className="stats-row stats-row-3">
                                            {[
                                                { label: 'Total Completed', value: kpiData.totalCompletedTasks, icon: <CheckCircle2 size={18} />, variant: 'teal', subtext: 'Completed tasks' },
                                                { label: 'On-Time Tasks', value: kpiData.totalOnTimeTasks, icon: <CheckCircle2 size={18} />, variant: 'success', subtext: `${kpiData.overallOnTimeRate}% on-time rate` },
                                                { label: 'Late Tasks', value: kpiData.totalLateTasks, icon: <AlertCircle size={18} />, variant: 'danger', subtext: `${kpiData.overallLateRate}% late rate` },
                                            ].map(s => (
                                                <StatusCard key={s.label} icon={s.icon} variant={s.variant as any} label={s.label} value={s.value} subtext={s.subtext} />
                                            ))}
                                        </div>
                                        <div className="card" style={{ marginTop: 16 }}>
                                            <div className="card-header-layout">
                                                <h4 style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>Per-Employee Breakdown</h4>
                                                {kpiData.employeeKpis && <span className="report-pill blue">{kpiData.employeeKpis.length} employees</span>}
                                            </div>
                                            {kpiData.employeeKpis && kpiData.employeeKpis.length > 0 ? (
                                                <>
                                                    <div className="report-table-scroll-wrapper">
                                                        <table className="table-card-data-table report-data-table" style={{ width: '100%', minWidth: 780 }}>
                                                            <thead>
                                                                <tr>
                                                                    <th>Employee</th>
                                                                    <th>Department</th>
                                                                    <th style={{ textAlign: 'center' }}>Completed</th>
                                                                    <th style={{ textAlign: 'center' }}>On-Time</th>
                                                                    <th style={{ textAlign: 'center' }}>Late</th>
                                                                    <th style={{ textAlign: 'center' }}>On-Time Rate</th>
                                                                    <th style={{ textAlign: 'center' }}>Late Rate</th>
                                                                </tr>
                                                            </thead>
                                                            <tbody>
                                                                {pagedEmployeeKpis.map((kpi: any) => {
                                                                    const onTimeRate = kpi.onTimeRate ?? 0;
                                                                    const isGood = onTimeRate >= 80;
                                                                    const isWarning = onTimeRate >= 50 && onTimeRate < 80;
                                                                    return (
                                                                        <tr key={kpi.employeeId} style={{ borderBottom: '1px solid var(--border)' }}>
                                                                            <td style={{ padding: '8px 10px', fontWeight: 600 }}>{kpi.employeeName}</td>
                                                                            <td style={{ padding: '8px 10px', color: 'var(--text-secondary)' }}>{kpi.department}</td>
                                                                            <td style={{ padding: '8px 10px', textAlign: 'center' }}>{kpi.totalCompleted}</td>
                                                                            <td style={{ padding: '8px 10px', textAlign: 'center', color: 'var(--status-active)' }}>{kpi.onTimeCount}</td>
                                                                            <td style={{ padding: '8px 10px', textAlign: 'center', color: 'var(--status-failed)' }}>{kpi.lateCount}</td>
                                                                            <td style={{ padding: '8px 10px', textAlign: 'center' }}>
                                                                                <span className={`report-pill ${isGood ? 'success' : isWarning ? 'warning' : 'danger'}`}>
                                                                                    {onTimeRate}%
                                                                                </span>
                                                                            </td>
                                                                            <td style={{ padding: '8px 10px', textAlign: 'center', color: 'var(--text-secondary)' }}>{kpi.lateRate}%</td>
                                                                        </tr>
                                                                    );
                                                                })}
                                                            </tbody>
                                                        </table>
                                                    </div>
                                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 14px', borderTop: '1px solid var(--border)', flexWrap: 'wrap', gap: 8 }}>
                                                        <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                                                            Showing {Math.min((kpiPage - 1) * REPORT_PAGE_SIZE + 1, kpiData.employeeKpis.length)}–{Math.min(kpiPage * REPORT_PAGE_SIZE, kpiData.employeeKpis.length)} of {kpiData.employeeKpis.length} records
                                                        </span>
                                                        <Pagination
                                                            currentPage={kpiPage}
                                                            totalPages={totalKpiPages}
                                                            onPageChange={setKpiPage}
                                                        />
                                                    </div>
                                                </>
                                            ) : (
                                                <div className="empty-state" style={{ padding: '32px 0' }}>
                                                    <CheckCircle2 size={22} />
                                                    <p>No completed tasks found for the selected criteria.</p>
                                                </div>
                                            )}
                                        </div>
                                    </>
                                )}
                            </div>
                        </div>
                    )}
                </>
            )}


            {/* 2. Task Completion Report */}
            {reportSubTab === 'task-completion' && (
                <div className="report-two-col-grid">
                    <div className="report-two-col-left">
                        <div className="card report-filter-card">
                            <div className="report-section-header">
                                <div className="report-section-title-group">
                                    <div className="report-header-icon-box">
                                        <FileText size={18} />
                                    </div>
                                    <div>
                                        <h3 className="report-section-title">
                                            Task Completion Reports &amp; Logs
                                        </h3>
                                        <p className="report-section-subtitle">
                                            Audit granular task completion logs, individual performance metrics, and export data.
                                        </p>
                                    </div>
                                </div>
                            </div>
                            <div className="report-filter-bar">
                                <div className="report-filter-fields">
                                    <DateRangeEngineField
                                        dateRangeStart={tcFilter.dateRangeStart}
                                        dateRangeEnd={tcFilter.dateRangeEnd}
                                        onChange={(start, end) => setTcFilter(p => ({ ...p, dateRangeStart: start, dateRangeEnd: end }))}
                                        showFiscalYear={false}
                                    />
                                    <div className="field" style={{ minWidth: 170 }}>
                                        <label>Employee Filter</label>
                                        <SearchableSelect
                                            value={tcFilter.employeeId}
                                            onChange={val => setTcFilter(p => ({ ...p, employeeId: val }))}
                                            options={allEmployeeOptions.map(m => ({ value: m.accountId, label: m.employeeName }))}
                                            placeholder="All Employees"
                                            searchPlaceholder="Search employees..."
                                            width="100%"
                                        />
                                    </div>
                                    <div className="field" style={{ width: 130 }}>
                                        <label>Priority</label>
                                        <select className="report-select"
                                            value={tcFilter.taskPriorityLevel}
                                            onChange={e => setTcFilter(p => ({ ...p, taskPriorityLevel: e.target.value }))}>
                                            <option value="">All Priorities</option>
                                            {PRIORITY_LEVELS.map(p => (
                                                <option key={p} value={p}>{p}</option>
                                            ))}
                                        </select>
                                    </div>
                                    <div className="field" style={{ width: 130 }}>
                                        <label>Status</label>
                                        <select className="report-select"
                                            value={tcFilter.taskStatus}
                                            onChange={e => setTcFilter(p => ({ ...p, taskStatus: e.target.value }))}>
                                            <option value="">All Statuses</option>
                                            {TASK_STATUSES_FILTER.map(s => (
                                                <option key={s} value={s}>{formatStatus(s)}</option>
                                            ))}
                                        </select>
                                    </div>
                                    <div className="field" style={{ width: 140 }}>
                                        <label>Category</label>
                                        <select className="report-select"
                                            value={tcFilter.taskCategory}
                                            onChange={e => setTcFilter(p => ({ ...p, taskCategory: e.target.value }))}>
                                            <option value="">All Categories</option>
                                            {TASK_CATEGORIES.map(c => (
                                                <option key={c} value={c}>{c}</option>
                                            ))}
                                        </select>
                                    </div>
                                </div>
                                <div className="report-filter-actions-right">
                                    <button className="btn" onClick={handleTcReset} title="Reset Filters"><RotateCcw size={14} /> Reset</button>
                                    {tcReport && (
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                            <select
                                                className="report-select"
                                                value={tcExportFormat}
                                                onChange={e => setTcExportFormat(e.target.value as 'Excel' | 'Pdf' | 'Csv')}
                                                style={{ width: 130, height: 34, fontSize: 12.5 }}
                                            >
                                                <option value="Excel">📊 Excel (.xlsx)</option>
                                                <option value="Pdf">📄 PDF (.pdf)</option>
                                                <option value="Csv">📝 CSV (.csv)</option>
                                            </select>
                                            <button className="btn" onClick={() => handleTcExport(tcExportFormat)} disabled={tcExporting} title={`Export as ${tcExportFormat}`} style={{ height: 34, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                                {tcExporting ? <Loader2 size={14} className="spin" /> : <Download size={14} />}
                                                <span>{tcExporting ? 'Exporting...' : 'Export'}</span>
                                            </button>
                                        </div>
                                    )}
                                    <button className="btn btn-teal" onClick={handleTcGenerate} disabled={tcLoading} style={{ height: 34 }}>
                                        {tcLoading ? <Loader2 size={14} className="spin" /> : <Filter size={14} />}
                                        {' '}{tcLoading ? 'Generating...' : 'Generate Report'}
                                    </button>
                                </div>
                            </div>
                        </div>

                        {tcError && (
                            <div className="card" style={{ marginTop: 16 }}>
                                <div className="report-error-msg">
                                    <AlertCircle size={18} />
                                    <span>{tcError}</span>
                                </div>
                            </div>
                        )}
                        {tcNoRecords && (
                            <div className="card" style={{ marginTop: 16 }}>
                                <div className="report-empty-state">
                                    <FileText size={26} />
                                    <p>No records found for selected criteria.</p>
                                </div>
                            </div>
                        )}

                        {tcReport && (
                            <>

                                {/* Visual Charts for Task Completion */}
                                <div className="report-charts-grid">
                                    <div className="card">
                                        <div className="card-header-layout">
                                            <h4 style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>Task Status Distribution</h4>
                                            <span className="report-pill teal">Status Breakdown</span>
                                        </div>
                                        <div className="report-chart-box">
                                            {tcChartData.length === 0 ? (
                                                <div className="report-empty-state"><p>No status data available.</p></div>
                                            ) : (
                                                <ResponsiveContainer width="100%" height="100%">
                                                    <PieChart>
                                                        <Pie
                                                            data={tcChartData}
                                                            cx="50%"
                                                            cy="43%"
                                                            innerRadius={40}
                                                            outerRadius={60}
                                                            paddingAngle={3}
                                                            dataKey="value"
                                                        >
                                                            {tcChartData.map((entry, index) => (
                                                                <Cell key={`cell-${index}`} fill={entry.fill} />
                                                            ))}
                                                        </Pie>
                                                        <Tooltip />
                                                        <Legend wrapperStyle={{ fontSize: 11, paddingTop: 4 }} />
                                                    </PieChart>
                                                </ResponsiveContainer>
                                            )}
                                        </div>
                                    </div>

                                    <div className="card">
                                        <div className="card-header-layout">
                                            <h4 style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>Tasks by Priority</h4>
                                            <span className="report-pill blue">Priority Distribution</span>
                                        </div>
                                        <div className="report-chart-box">
                                            <ResponsiveContainer width="100%" height="100%">
                                                <BarChart data={tcPriorityChartData} margin={{ top: 10, right: 10, left: -15, bottom: 5 }}>
                                                    <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                                                    <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                                                    <YAxis tick={{ fontSize: 11 }} />
                                                    <Tooltip />
                                                    <Bar dataKey="count" radius={[4, 4, 0, 0]}>
                                                        {tcPriorityChartData.map((entry, idx) => (
                                                            <Cell key={`prio-${idx}`} fill={entry.fill} />
                                                        ))}
                                                    </Bar>
                                                </BarChart>
                                            </ResponsiveContainer>
                                        </div>
                                    </div>
                                </div>

                            </>
                        )}
                    </div>
                    <div className="report-two-col-right">
                        {tcReport && (
                            <>
                                <div className="report-summary-grid">
                                    <StatusCard icon={<ClipboardList size={20} strokeWidth={2.3} />} variant='teal' label="ASSIGNED" value={String(tcReport.totalTasksAssigned)} subtext="Total tasks" />
                                    <StatusCard icon={<CheckCircle2 size={20} strokeWidth={2.3} />} variant="success" label="COMPLETED" value={String(tcReport.totalTasksCompleted)} subtext="Tasks finished" />
                                    <StatusCard icon={<Loader2 size={20} strokeWidth={2.3} />} variant="warning" label="IN PROGRESS" value={String(tcReport.totalTasksInProgress)} subtext="Ongoing" />
                                    <StatusCard icon={<Eye size={20} strokeWidth={2.3} />} variant='teal' label="PENDING REVIEW" value={String(tcReport.totalTasksPendingReview)} subtext="Awaiting review" />
                                    <StatusCard icon={<AlertCircle size={20} strokeWidth={2.3} />} variant="danger" label="OVERDUE" value={String(tcReport.totalOverdueTasks)} subtext="Past deadline" />
                                    <StatusCard icon={<BarChart3 size={20} strokeWidth={2.3} />} variant="success" label="COMPLETION RATE" value={`${tcReport.taskCompletionRate}%`} subtext="Completion rate" />
                                    <StatusCard icon={<CheckCircle2 size={20} strokeWidth={2.3} />} variant="success" label="ON-TIME RATE" value={`${tcReport.overallOnTimeRate ?? 0}%`} subtext="On-time delivery" />
                                    <StatusCard icon={<Calendar size={20} strokeWidth={2.3} />} variant="warning" label="AVG TIME" value={`${(tcReport.averageTaskCompletionTimeHours ?? 0).toFixed(1)}h`} subtext="Per task avg" />
                                </div>
                                <div className="card" style={{ marginTop: 16 }}>
                                    <div className="card-header-layout">
                                        <h4 style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>Employee Performance Summary ({tcReport.employeePerformanceSummary?.length || 0} employees)</h4>
                                    </div>
                                    {tcReport.employeePerformanceSummary && tcReport.employeePerformanceSummary.length > 0 ? (
                                        <>
                                            <div className="report-table-scroll-wrapper">
                                                <table className="table-card-data-table report-data-table" style={{ width: '100%' }}>
                                                    <thead>
                                                        <tr>
                                                            <th>Employee</th>
                                                            <th style={{ textAlign: 'center' }}>Assigned</th>
                                                            <th style={{ textAlign: 'center' }}>Completed</th>
                                                            <th style={{ textAlign: 'center' }}>Rate</th>
                                                            <th style={{ textAlign: 'center' }}>Avg Time (h)</th>
                                                        </tr>
                                                    </thead>
                                                    <tbody>
                                                        {pagedTcEmp.map(ep => (
                                                            <tr key={ep.employeeName} style={{ borderBottom: '1px solid var(--border)' }}>
                                                                <td style={{ padding: '8px 10px', fontWeight: 600 }}>{ep.employeeName}</td>
                                                                <td style={{ padding: '8px 10px', textAlign: 'center' }}>{ep.totalAssigned}</td>
                                                                <td style={{ padding: '8px 10px', textAlign: 'center' }}>{ep.totalCompleted}</td>
                                                                <td style={{ padding: '8px 10px', textAlign: 'center' }}>
                                                                    <span className={`report-pill ${ep.completionRate >= 80 ? 'success' : ep.completionRate >= 50 ? 'warning' : 'danger'}`}>
                                                                        {ep.completionRate}%
                                                                    </span>
                                                                </td>
                                                                <td style={{ padding: '8px 10px', textAlign: 'center', color: 'var(--text-secondary)' }}>{(ep.averageCompletionTimeHours ?? 0).toFixed(1)}h</td>
                                                            </tr>
                                                        ))}
                                                    </tbody>
                                                </table>
                                            </div>
                                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 14px', borderTop: '1px solid var(--border)', flexWrap: 'wrap', gap: 8 }}>
                                                <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                                                    Showing {Math.min((tcEmpPage - 1) * REPORT_PAGE_SIZE + 1, tcReport.employeePerformanceSummary.length)}–{Math.min(tcEmpPage * REPORT_PAGE_SIZE, tcReport.employeePerformanceSummary.length)} of {tcReport.employeePerformanceSummary.length} records
                                                </span>
                                                <Pagination
                                                    currentPage={tcEmpPage}
                                                    totalPages={totalTcEmpPages}
                                                    onPageChange={setTcEmpPage}
                                                />
                                            </div>
                                        </>
                                    ) : (
                                        <div className="empty-state" style={{ padding: '32px 0' }}>
                                            <CheckCircle2 size={22} />
                                            <p>No employee data for selected criteria.</p>
                                        </div>
                                    )}
                                </div>
                            </>
                        )}
                    </div>
                    {tcReport && (
                        <div className="card report-full-width-span">
                            <div className="card-header-layout">
                                <h4 style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>Granular Task Execution Logs ({tcReport.tasks?.length || 0} tasks)</h4>
                            </div>
                            {tcReport.tasks && tcReport.tasks.length > 0 ? (
                                <>
                                    <div className="report-table-scroll-wrapper">
                                        <table className="table-card-data-table report-data-table" style={{ width: '100%', minWidth: 960 }}>
                                            <thead>
                                                <tr>
                                                    <th>Task Ref &amp; Title</th>
                                                    <th>Assigned / Completed By</th>
                                                    <th>Department</th>
                                                    <th style={{ textAlign: 'center' }}>Priority</th>
                                                    <th>Deadline</th>
                                                    <th>Last Updated</th>
                                                    <th style={{ textAlign: 'center' }}>Timeliness Status</th>
                                                    <th style={{ textAlign: 'center' }}>Current Status</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {pagedTcTasks.map((task) => {
                                                    const isCompleted = task.status === 'Completed';
                                                    const isOverdue = !isCompleted && !task.isOnTime;
                                                    return (
                                                        <tr key={task.taskId} style={{ borderBottom: '1px solid var(--border)' }}>
                                                            <td style={{ padding: '8px 10px', fontWeight: 600 }}>
                                                                <div>{task.title}</div>
                                                                <div style={{ fontSize: 11, color: 'var(--text-secondary)', fontFamily: 'monospace' }}>Ref: {task.taskReferenceNumber}</div>
                                                            </td>
                                                            <td style={{ padding: '8px 10px' }}>
                                                                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 500 }}>
                                                                    <User size={13} style={{ color: 'var(--primary)', flexShrink: 0 }} />
                                                                    <span>{task.assignedEmployee || 'Unassigned'}</span>
                                                                </div>
                                                            </td>
                                                            <td style={{ padding: '8px 10px', color: 'var(--text-secondary)', fontSize: 12 }}>{task.department || 'N/A'}</td>
                                                            <td style={{ padding: '8px 10px', textAlign: 'center' }}>
                                                                <span className={`report-pill ${task.priority === 'Urgent' ? 'danger' : task.priority === 'High' ? 'warning' : 'blue'}`}>
                                                                    {task.priority}
                                                                </span>
                                                            </td>
                                                            <td style={{ padding: '8px 10px', fontSize: 11.5 }}>
                                                                {formatReportDateTime(task.deadline)}
                                                            </td>
                                                            <td style={{ padding: '8px 10px', fontSize: 11.5 }}>
                                                                {formatReportDateTime(task.completedAt || (task as any).updatedAt)}
                                                            </td>
                                                            <td style={{ padding: '8px 10px', textAlign: 'center' }}>
                                                                <span className={`report-pill ${isCompleted
                                                                    ? (task.isOnTime ? 'success' : 'danger')
                                                                    : (isOverdue ? 'danger' : 'warning')}`}>
                                                                    {isCompleted
                                                                        ? (task.isOnTime ? '✅ On-Time' : `⏰ Late ${task.overdueHours > 0 ? `(+${task.overdueHours.toFixed(1)}h)` : ''}`)
                                                                        : (isOverdue ? `⚠️ Overdue ${task.overdueHours > 0 ? `(+${task.overdueHours.toFixed(1)}h)` : ''}` : '⏳ In Progress')}
                                                                </span>
                                                            </td>
                                                            <td style={{ padding: '8px 10px', textAlign: 'center' }}>
                                                                <span className="report-pill teal">{formatStatus(task.status)}</span>
                                                            </td>
                                                        </tr>
                                                    );
                                                })}
                                            </tbody>
                                        </table>
                                    </div>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 14px', borderTop: '1px solid var(--border)', flexWrap: 'wrap', gap: 8 }}>
                                        <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                                            Showing {Math.min((tcLogsPage - 1) * REPORT_PAGE_SIZE + 1, tcReport.tasks.length)}–{Math.min(tcLogsPage * REPORT_PAGE_SIZE, tcReport.tasks.length)} of {tcReport.tasks.length} records
                                        </span>
                                        <Pagination
                                            currentPage={tcLogsPage}
                                            totalPages={totalTcLogPages}
                                            onPageChange={setTcLogsPage}
                                        />
                                    </div>
                                </>
                            ) : (
                                <div className="empty-state" style={{ padding: '32px 0' }}>
                                    <CheckCircle2 size={22} />
                                    <p>No task execution logs available for selected range.</p>
                                </div>
                            )}
                        </div>

                    )}
                </div>
            )}

            {/* 3. Operational Summary Report */}
            {reportSubTab === 'operational-summary' && (
                <div className="report-two-col-grid">
                    <div className="report-two-col-left">
                        <div className="card report-filter-card">
                            <div className="report-section-header">
                                <div className="report-section-title-group">
                                    <div className="report-header-icon-box indigo">
                                        <Activity size={18} />
                                    </div>
                                    <div>
                                        <h3 className="report-section-title">
                                            Operational Summary &amp; SLA Compliance
                                        </h3>
                                        <p className="report-section-subtitle">
                                            Department workload balance, capacity utilization, and operational SLA breach indicators.
                                        </p>
                                    </div>
                                </div>
                            </div>
                            <div className="report-filter-bar">
                                <div className="report-filter-fields">
                                    <DateRangeEngineField
                                        dateRangeStart={opFilter.dateRangeStart}
                                        dateRangeEnd={opFilter.dateRangeEnd}
                                        onChange={(start, end) => setOpFilter(p => ({ ...p, dateRangeStart: start, dateRangeEnd: end }))}
                                        showFiscalYear={false}
                                    />
                                    <div className="field" style={{ width: 170 }}>
                                        <label>Department</label>
                                        <select className="report-select"
                                            value={opFilter.departmentId}
                                            onChange={e => setOpFilter(p => ({ ...p, departmentId: e.target.value }))}>
                                            <option value="">All Departments</option>
                                            {departments.map(d => (
                                                <option key={d.id} value={d.id}>{d.name}</option>
                                            ))}
                                        </select>
                                    </div>
                                    <div className="field" style={{ minWidth: 180 }}>
                                        <label>Employee Filter</label>
                                        <SearchableSelect
                                            value={opFilter.employeeId}
                                            onChange={val => setOpFilter(p => ({ ...p, employeeId: val }))}
                                            options={allEmployeeOptions.map(e => ({ value: e.accountId, label: e.employeeName }))}
                                            placeholder="All Employees"
                                            searchPlaceholder="Search employees..."
                                            width="100%"
                                        />
                                    </div>
                                </div>
                                <div className="report-filter-actions-right">
                                    <button className="btn" onClick={handleOpReset} title="Reset Filters"><RotateCcw size={14} /> Reset</button>
                                    {opReport && (
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                            <select
                                                className="report-select"
                                                value={opFilter.reportFormat}
                                                onChange={e => setOpFilter(p => ({ ...p, reportFormat: e.target.value as any }))}
                                                style={{ width: 130, height: 34, fontSize: 12.5 }}
                                            >
                                                <option value="PDF">📄 PDF (.pdf)</option>
                                                <option value="EXCEL">📊 Excel (.xlsx)</option>
                                                <option value="CSV">📝 CSV (.csv)</option>
                                            </select>
                                            <button className="btn" onClick={() => handleOpDownload()} disabled={opDownloading} title={`Download as ${opFilter.reportFormat}`} style={{ height: 34, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                                {opDownloading ? <Loader2 size={14} className="spin" /> : <Download size={14} />}
                                                <span>{opDownloading ? 'Downloading...' : 'Export'}</span>
                                            </button>
                                        </div>
                                    )}
                                    <button className="btn btn-teal" onClick={handleOpGenerate} disabled={opLoading} style={{ height: 34 }}>
                                        {opLoading ? <Loader2 size={14} className="spin" /> : <Filter size={14} />}
                                        {' '}{opLoading ? 'Generating...' : 'Generate Report'}
                                    </button>
                                </div>
                            </div>
                        </div>

                        {opError && (
                            <div className="card" style={{ marginTop: 16 }}>
                                <div className="report-error-msg">
                                    <AlertCircle size={18} />
                                    <span>{opError}</span>
                                </div>
                            </div>
                        )}
                        {opNoRecords && (
                            <div className="card" style={{ marginTop: 16 }}>
                                <div className="report-empty-state">
                                    <FileText size={26} />
                                    <p>No records found for selected criteria.</p>
                                </div>
                            </div>
                        )}

                        {opReport && (
                            <>

                                {/* Visual Charts for Operational Report */}
                                <div className="report-charts-grid">
                                    <div className="card">
                                        <div className="card-header-layout">
                                            <h4 style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>Department Task Volume &amp; SLA Breaches</h4>
                                            <span className="report-pill teal">By Department</span>
                                        </div>
                                        <div className="report-chart-box">
                                            <ResponsiveContainer width="100%" height="100%">
                                                <BarChart data={opReport.departmentSummaries?.slice(0, 6).map(d => ({
                                                    name: (d.departmentName || 'Dept').split(' ')[0],
                                                    Total: d.totalTasks,
                                                    Completed: d.completedTasks,
                                                    'SLA Breached': d.slaBreachedTasks,
                                                })) || []} margin={{ top: 10, right: 10, left: -15, bottom: 5 }}>
                                                    <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                                                    <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                                                    <YAxis tick={{ fontSize: 11 }} />
                                                    <Tooltip />
                                                    <Legend wrapperStyle={{ fontSize: 11, paddingTop: 4 }} />
                                                    <Bar dataKey="Total" fill="#0284c7" radius={[4, 4, 0, 0]} />
                                                    <Bar dataKey="Completed" fill="#05cd99" radius={[4, 4, 0, 0]} />
                                                    <Bar dataKey="SLA Breached" fill="#ee5d50" radius={[4, 4, 0, 0]} />
                                                </BarChart>
                                            </ResponsiveContainer>
                                        </div>
                                    </div>

                                    <div className="card">
                                        <div className="card-header-layout">
                                            <h4 style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>Workload by Priority</h4>
                                            <span className="report-pill blue">Distribution</span>
                                        </div>
                                        <div className="report-chart-box">
                                            {opReport.workloadByPriority && opReport.workloadByPriority.length > 0 ? (
                                                <ResponsiveContainer width="100%" height="100%">
                                                    <BarChart data={opReport.workloadByPriority.map(w => ({
                                                        name: w.categoryName,
                                                        Tasks: w.taskCount,
                                                    }))} margin={{ top: 10, right: 10, left: -15, bottom: 5 }}>
                                                        <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                                                        <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                                                        <YAxis tick={{ fontSize: 11 }} />
                                                        <Tooltip />
                                                        <Bar dataKey="Tasks" fill="#4318ff" radius={[4, 4, 0, 0]} />
                                                    </BarChart>
                                                </ResponsiveContainer>
                                            ) : (
                                                <div className="report-empty-state"><p>No priority breakdown data.</p></div>
                                            )}
                                        </div>
                                    </div>
                                </div>

                                {/* Department SLA Breach & Workload Balance Table */}
                            </>
                        )}
                    </div>
                    <div className="report-two-col-right">
                        {opReport && (
                            <>
                                <div className="report-summary-grid">
                                    <StatusCard icon={<ClipboardList size={20} strokeWidth={2.3} />} variant='teal' label="TOTAL TASKS" value={String(opReport.totalTasks)} subtext="All tasks" />
                                    <StatusCard icon={<CheckCircle2 size={20} strokeWidth={2.3} />} variant="success" label="COMPLETED" value={String(opReport.completedTasks)} subtext="Tasks finished" />
                                    <StatusCard icon={<Loader2 size={20} strokeWidth={2.3} />} variant="warning" label="PENDING" value={String(opReport.pendingTasks)} subtext="Not yet completed" />
                                    <StatusCard icon={<AlertCircle size={20} strokeWidth={2.3} />} variant="danger" label="OVERDUE" value={String(opReport.overdueTasks)} subtext="Past deadline" />
                                    <StatusCard icon={<BarChart3 size={20} strokeWidth={2.3} />} variant="success" label="COMPLETION RATE" value={`${opReport.taskCompletionRate.toFixed(1)}%`} subtext="Overall rate" />
                                    <StatusCard icon={<CheckCircle2 size={20} strokeWidth={2.3} />} variant="success" label="ON-TIME RATE" value={`${(opReport.overallOnTimeRate ?? 0).toFixed(1)}%`} subtext="On-time delivery" />
                                    <StatusCard icon={<AlertCircle size={20} strokeWidth={2.3} />} variant="danger" label="SLA BREACH RATE" value={`${(opReport.overallSlaBreachRate ?? 0).toFixed(1)}%`} subtext="Missed SLA" />
                                </div>
                                {opReport.departmentSummaries && opReport.departmentSummaries.length > 0 && (
                                    <div className="card" style={{ marginTop: 16 }}>
                                        <div className="card-header-layout">
                                            <div>
                                                <h4 style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>Department / Team Workload &amp; SLA Breach Risk</h4>
                                                <p style={{ margin: '3px 0 0', fontSize: 12, color: 'var(--text-secondary)' }}>
                                                    Monitor department SLA hits, team capacity, and active bottlenecks.
                                                </p>
                                            </div>
                                            <span className="report-pill blue">{opReport.departmentSummaries.length} Teams</span>
                                        </div>
                                        <div className="report-table-scroll-wrapper">
                                            <table className="table-card-data-table report-data-table" style={{ width: '100%', minWidth: 980 }}>
                                                <thead>
                                                    <tr>
                                                        <th>Department / Team</th>
                                                        <th style={{ textAlign: 'center' }}>Total Tasks</th>
                                                        <th style={{ textAlign: 'center' }}>Completed</th>
                                                        <th style={{ textAlign: 'center' }}>Active</th>
                                                        <th style={{ textAlign: 'center' }}>SLA Breached</th>
                                                        <th style={{ textAlign: 'center' }}>SLA Hit Risk</th>
                                                        <th style={{ textAlign: 'center' }}>On-Time Rate</th>
                                                        <th style={{ textAlign: 'center' }}>Tasks / Member</th>
                                                        <th style={{ textAlign: 'center' }}>Team Capacity Status</th>
                                                    </tr>
                                                </thead>
                                                <tbody>
                                                    {pagedOpDept.map((dept) => {
                                                        const status = dept.workloadBalanceStatus || 'Balanced';
                                                        const isBalanced = status === 'Balanced';
                                                        const isModerate = status === 'Moderate';
                                                        const hasBreach = (dept.slaBreachedTasks || 0) > 0;
                                                        const isHighBreach = (dept.slaBreachRate || 0) >= 15;
                                                        return (
                                                            <tr key={dept.departmentName} style={{ borderBottom: '1px solid var(--border)' }}>
                                                                <td style={{ padding: '8px 10px', fontWeight: 600 }}>{dept.departmentName}</td>
                                                                <td style={{ padding: '8px 10px', textAlign: 'center' }}>{dept.totalTasks}</td>
                                                                <td style={{ padding: '8px 10px', textAlign: 'center', color: 'var(--status-active)', fontWeight: 600 }}>{dept.completedTasks}</td>
                                                                <td style={{ padding: '8px 10px', textAlign: 'center', fontWeight: 600 }}>{dept.activeTasks}</td>
                                                                <td style={{ padding: '8px 10px', textAlign: 'center', color: hasBreach ? 'var(--status-failed)' : 'var(--text-secondary)', fontWeight: 700 }}>
                                                                    {dept.slaBreachedTasks}
                                                                </td>
                                                                <td style={{ padding: '8px 10px', textAlign: 'center' }}>
                                                                    <span className={`report-pill ${hasBreach || isHighBreach ? 'danger' : dept.slaBreachRate > 0 ? 'warning' : 'success'}`}>
                                                                        {hasBreach || isHighBreach
                                                                            ? (dept.slaBreachedTasks > 0 ? `🚨 ${dept.slaBreachedTasks} SLA Breached` : `🚨 ${dept.slaBreachRate.toFixed(1)}% Breach Risk`)
                                                                            : dept.slaBreachRate > 0 ? `⚠️ ${dept.slaBreachRate.toFixed(1)}% Watch` : '✅ SLA Healthy'}
                                                                    </span>
                                                                </td>
                                                                <td style={{ padding: '8px 10px', textAlign: 'center', color: 'var(--status-active)', fontWeight: 600 }}>
                                                                    {dept.onTimeRate.toFixed(1)}%
                                                                </td>
                                                                <td style={{ padding: '8px 10px', textAlign: 'center', fontWeight: 600 }}>
                                                                    {dept.tasksPerMember.toFixed(1)}
                                                                </td>
                                                                <td style={{ padding: '8px 10px', textAlign: 'center' }}>
                                                                    <span className={`report-pill ${isBalanced ? 'success' : isModerate ? 'warning' : 'danger'}`}>
                                                                        {isBalanced ? '🌿 ' : isModerate ? '⚠️ ' : '🔥 '}{status}
                                                                    </span>
                                                                </td>
                                                            </tr>
                                                        );
                                                    })}
                                                </tbody>
                                            </table>
                                        </div>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 14px', borderTop: '1px solid var(--border)', flexWrap: 'wrap', gap: 8 }}>
                                            <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                                                Showing {Math.min((opDeptPage - 1) * REPORT_PAGE_SIZE + 1, opReport.departmentSummaries.length)}–{Math.min(opDeptPage * REPORT_PAGE_SIZE, opReport.departmentSummaries.length)} of {opReport.departmentSummaries.length} records
                                            </span>
                                            <Pagination
                                                currentPage={opDeptPage}
                                                totalPages={totalOpDeptPages}
                                                onPageChange={setOpDeptPage}
                                            />
                                        </div>
                                    </div>
                                )}

                                {/* Employee Workload & Overload Watchlist */}
                                <div className="card" style={{ marginTop: 16 }}>
                                    <div className="card-header-layout">
                                        <div>
                                            <h4 style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>Employee Workload &amp; Overload Watchlist</h4>
                                            <p style={{ margin: '3px 0 0', fontSize: 12, color: 'var(--text-secondary)' }}>
                                                Identify employees who are overloaded or at risk of SLA delays.
                                            </p>
                                        </div>
                                        <span className="report-pill teal">{opReport.employeePerformanceSummary?.length || 0} Members</span>
                                    </div>
                                    <DataTable title=""
                                        headers={['Employee', 'Assigned Load', 'Completed', 'Overdue / At Risk', 'Completion Rate', 'Workload & Capacity Status']}
                                        loading={false} emptyMessage="No employee data for selected criteria."
                                        totalRecords={opReport.employeePerformanceSummary?.length || 0}
                                        currentPage={opEmpPage}
                                        totalPages={totalOpEmpPages}
                                        onPageChange={setOpEmpPage}
                                        pageSize={REPORT_PAGE_SIZE}>
                                        {pagedOpEmp.map(ep => {
                                            const isOverloaded = (ep.assigned || 0) >= 6;
                                            const isModerate = (ep.assigned || 0) >= 3;
                                            const hasOverdue = (ep.overdue || 0) > 0;
                                            return (
                                                <tr key={ep.employeeName}>
                                                    <td style={{ fontWeight: 600 }}>{ep.employeeName}</td>
                                                    <td style={{ textAlign: 'center', fontWeight: 700 }}>{ep.assigned}</td>
                                                    <td style={{ textAlign: 'center', color: 'var(--status-active)', fontWeight: 600 }}>{ep.completed}</td>
                                                    <td style={{ textAlign: 'center', color: hasOverdue ? 'var(--status-failed)' : 'var(--text-secondary)', fontWeight: 700 }}>
                                                        {ep.overdue}
                                                    </td>
                                                    <td style={{ textAlign: 'center', fontWeight: 600 }}>{ep.completionRate.toFixed(1)}%</td>
                                                    <td style={{ textAlign: 'center' }}>
                                                        <span className={`report-pill ${isOverloaded ? 'danger' : isModerate ? 'warning' : 'success'}`}>
                                                            {isOverloaded ? <><Flame size={12} /> Overloaded ({ep.assigned})</> : isModerate ? `⚠️ Moderate (${ep.assigned})` : `🌿 Balanced (${ep.assigned})`}
                                                        </span>
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </DataTable>
                                </div>
                            </>
                        )}
                    </div>
                </div>
            )}

            {/* 4. Performance Report */}
            {reportSubTab === 'performance-report' && (
                <div className="report-two-col-grid">
                    <div className="report-two-col-left">
                        <div className="card report-filter-card">
                            <div className="report-section-header">
                                <div className="report-section-title-group">
                                    <div className="report-header-icon-box amber">
                                        <TrendingUp size={18} />
                                    </div>
                                    <div>
                                        <h3 className="report-section-title">
                                            Performance &amp; Quality Indicators (5 Core KPIs)
                                        </h3>
                                        <p className="report-section-subtitle">
                                            Holistic assessment of Completion Rate, On-Time Delivery, SLA Breach Rate, Rework Rate, and Output Volume.
                                        </p>
                                    </div>
                                </div>
                            </div>
                            <div className="report-filter-bar">
                                <div className="report-filter-fields">
                                    <DateRangeEngineField
                                        dateRangeStart={prFilter.dateRangeStart}
                                        dateRangeEnd={prFilter.dateRangeEnd}
                                        onChange={(start, end) => setPrFilter(prev => ({ ...prev, dateRangeStart: start, dateRangeEnd: end }))}
                                        activeChunk={prFilter.period === 'Weekly' ? 'Monthly' : (prFilter.period as TimeChunk)}
                                        onChunkChange={chunk => setPrFilter(prev => ({ ...prev, period: chunk }))}
                                        showFiscalYear={false}
                                    />
                                    <div className="field" style={{ minWidth: 170 }}>
                                        <label>Employee Filter</label>
                                        <SearchableSelect
                                            value={prFilter.employeeId}
                                            onChange={val => setPrFilter(prev => ({ ...prev, employeeId: val }))}
                                            options={allEmployeeOptions.map(m => ({ value: m.accountId, label: m.employeeName }))}
                                            placeholder="All Employees"
                                            searchPlaceholder="Search employees..."
                                            width="100%"
                                        />
                                    </div>
                                    <div className="field" style={{ minWidth: 170 }}>
                                        <label>Department</label>
                                        <SearchableSelect
                                            value={prFilter.departmentId}
                                            onChange={val => setPrFilter(prev => ({ ...prev, departmentId: val }))}
                                            options={departments.map(d => ({ value: d.id, label: d.name }))}
                                            placeholder="All Departments"
                                            searchPlaceholder="Search departments..."
                                            width="100%"
                                        />
                                    </div>
                                </div>
                                <div className="report-filter-actions-right">
                                    {prData && (
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                            <select
                                                className="report-select"
                                                value={prExportFormat}
                                                onChange={e => setPrExportFormat(e.target.value as 'Excel' | 'Pdf' | 'Csv')}
                                                style={{ width: 130, height: 34, fontSize: 12.5 }}
                                            >
                                                <option value="Excel">📊 Excel (.xlsx)</option>
                                                <option value="Pdf">📄 PDF (.pdf)</option>
                                                <option value="Csv">📝 CSV (.csv)</option>
                                            </select>
                                            <button className="btn" onClick={() => handlePrExport(prExportFormat)} disabled={prExporting} title={`Export as ${prExportFormat}`} style={{ height: 34, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                                {prExporting ? <Loader2 size={14} className="spin" /> : <Download size={14} />}
                                                <span>{prExporting ? 'Exporting...' : 'Export'}</span>
                                            </button>
                                        </div>
                                    )}
                                    <button className="btn btn-teal" onClick={handlePrGenerate} disabled={prLoading} style={{ height: 34 }}>
                                        {prLoading ? <><Loader2 size={14} className="spin" /> Generating...</> : <><Filter size={14} /> Generate Report</>}
                                    </button>
                                </div>
                            </div>
                        </div>

                        {prError && (
                            <div className="card" style={{ marginTop: 16 }}>
                                <div className="empty-state">
                                    <AlertCircle size={22} style={{ color: 'var(--danger)' }} />
                                    <p>{prError}</p>
                                </div>
                            </div>
                        )}

                        {prNoRecords && (
                            <div className="card" style={{ marginTop: 16 }}>
                                <div className="report-empty-state">
                                    <FileText size={22} />
                                    <p>No completed tasks found for the selected criteria.</p>
                                </div>
                            </div>
                        )}

                        {prData && !prError && !prNoRecords && (
                            <>
                                {/* Part 2: The 5 KPIs Row or Single Employee Focus */}
                                {selectedPrEmp ? (
                                    <div className="card" style={{ marginTop: 16, borderLeft: '4px solid #4318ff' }}>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 16 }}>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                                                <button
                                                    className="btn btn-secondary btn-sm"
                                                    onClick={() => setSelectedPrEmpId('')}
                                                    style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
                                                >
                                                    <ArrowLeft size={14} /> All Employees Overview
                                                </button>
                                                <div>
                                                    <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8 }}>
                                                        👤 {selectedPrEmp.employeeName}
                                                        <span className="report-pill teal">{selectedPrEmp.role || 'Member'}</span>
                                                        <span className="report-pill blue">{selectedPrEmp.department}</span>
                                                    </h3>
                                                    <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                                                        Single Employee Performance History over {prData.period} Period ({prData.dateRangeStart?.split('T')[0]} to {prData.dateRangeEnd?.split('T')[0]})
                                                    </span>
                                                </div>
                                            </div>
                                            <div>
                                                {selectedPrEmp.completionRate >= 90 && selectedPrEmp.onTimeRate >= 90 ? (
                                                    <span className="report-pill success" style={{ padding: '5px 12px', fontSize: 12 }}>
                                                        🌟 Top Performer (Exceeding SLA)
                                                    </span>
                                                ) : selectedPrEmp.slaBreachRate > 15 ? (
                                                    <span className="report-pill danger" style={{ padding: '5px 12px', fontSize: 12 }}>
                                                        ⚠️ High SLA Breach Risk (Needs Coaching)
                                                    </span>
                                                ) : (
                                                    <span className="report-pill blue" style={{ padding: '5px 12px', fontSize: 12 }}>
                                                        👍 Reliable &amp; Consistent Output
                                                    </span>
                                                )}
                                            </div>
                                        </div>

                                        {/* Individual 5 KPIs */}
                                        <div className="stats-row stats-row-5">
                                            <StatusCard
                                                icon={<BarChart3 size={18} />}
                                                variant="teal"
                                                label="1. COMPLETION RATE"
                                                value={`${selectedPrEmp.completionRate ?? 0}%`}
                                                subtext={`${selectedPrEmp.totalCompleted} of ${selectedPrEmp.totalAssigned} assigned`}
                                            />
                                            <StatusCard
                                                icon={<CheckCircle2 size={18} />}
                                                variant="success"
                                                label="2. ON-TIME RATE"
                                                value={`${selectedPrEmp.onTimeRate ?? 0}%`}
                                                subtext="Delivered within SLA"
                                            />
                                            <StatusCard
                                                icon={<AlertCircle size={18} />}
                                                variant="danger"
                                                label="3. SLA BREACH RATE"
                                                value={`${selectedPrEmp.slaBreachRate ?? 0}%`}
                                                subtext="Tasks missed deadline"
                                            />
                                            <StatusCard
                                                icon={<RotateCcw size={18} />}
                                                variant="warning"
                                                label="4. REWORK RATE"
                                                value={`${selectedPrEmp.reworkRate ?? 0}%`}
                                                subtext="Tasks revised"
                                            />
                                            <StatusCard
                                                icon={<ClipboardList size={18} />}
                                                variant="teal"
                                                label="5. TOTAL OUTPUT"
                                                value={selectedPrEmp.totalCompleted}
                                                subtext="Completed tasks"
                                            />
                                        </div>

                                        {/* Visual Chart for this Employee */}
                                        <div className="report-charts-grid" style={{ marginTop: 16 }}>
                                            <div className="card" style={{ background: 'var(--bg-secondary, #fafbfc)' }}>
                                                <div className="card-header-layout">
                                                    <h4 style={{ margin: 0, fontSize: 13, fontWeight: 700 }}>Individual Quality &amp; Efficiency Breakdown</h4>
                                                    <span className="report-pill teal">5 Core KPI Benchmark</span>
                                                </div>
                                                <div className="report-chart-box" style={{ height: 210, minHeight: 210 }}>
                                                    <ResponsiveContainer width="100%" height="100%">
                                                        <BarChart data={[
                                                            { name: 'Completion', rate: selectedPrEmp.completionRate || 0, fill: '#05cd99' },
                                                            { name: 'On-Time', rate: selectedPrEmp.onTimeRate || 0, fill: '#0284c7' },
                                                            { name: 'SLA Breach', rate: selectedPrEmp.slaBreachRate || 0, fill: '#ee5d50' },
                                                            { name: 'Rework', rate: selectedPrEmp.reworkRate || 0, fill: '#ffb547' },
                                                        ]} margin={{ top: 10, right: 10, left: -15, bottom: 5 }}>
                                                            <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                                                            <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                                                            <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} unit="%" />
                                                            <Tooltip formatter={(val: any) => [`${val}%`, 'Score']} />
                                                            <Bar dataKey="rate" radius={[4, 4, 0, 0]}>
                                                                {[
                                                                    <Cell key="ic0" fill="#05cd99" />,
                                                                    <Cell key="ic1" fill="#0284c7" />,
                                                                    <Cell key="ic2" fill="#ee5d50" />,
                                                                    <Cell key="ic3" fill="#ffb547" />
                                                                ]}
                                                            </Bar>
                                                        </BarChart>
                                                    </ResponsiveContainer>
                                                </div>
                                            </div>

                                            <div className="card" style={{ background: 'var(--bg-secondary, #fafbfc)' }}>
                                                <div className="card-header-layout">
                                                    <h4 style={{ margin: 0, fontSize: 13, fontWeight: 700 }}>Workload &amp; Delivery Ratio</h4>
                                                    <span className="report-pill blue">Volume Breakdown</span>
                                                </div>
                                                <div className="report-chart-box" style={{ height: 210, minHeight: 210 }}>
                                                    <ResponsiveContainer width="100%" height="100%">
                                                        <BarChart data={[
                                                            { name: 'Assigned', count: selectedPrEmp.totalAssigned || 0, fill: '#4318ff' },
                                                            { name: 'Completed', count: selectedPrEmp.totalCompleted || 0, fill: '#05cd99' },
                                                            { name: 'Remaining / Active', count: Math.max(0, (selectedPrEmp.totalAssigned || 0) - (selectedPrEmp.totalCompleted || 0)), fill: '#ffb547' },
                                                        ]} margin={{ top: 10, right: 10, left: -15, bottom: 5 }}>
                                                            <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                                                            <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                                                            <YAxis tick={{ fontSize: 11 }} />
                                                            <Tooltip formatter={(val: any) => [`${val} tasks`, 'Count']} />
                                                            <Bar dataKey="count" radius={[4, 4, 0, 0]}>
                                                                {[
                                                                    <Cell key="wb0" fill="#4318ff" />,
                                                                    <Cell key="wb1" fill="#05cd99" />,
                                                                    <Cell key="wb2" fill="#ffb547" />
                                                                ]}
                                                            </Bar>
                                                        </BarChart>
                                                    </ResponsiveContainer>
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                            ) : (
                                <>

                                    {/* Visual Charts for Performance Report */}
                                    <div className="report-charts-grid">
                                        <div className="card">
                                            <div className="card-header-layout">
                                                <h4 style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>Core 5 KPIs Summary (%)</h4>
                                                <span className="report-pill teal">KPI Index</span>
                                            </div>
                                            <div className="report-chart-box">
                                                <ResponsiveContainer width="100%" height="100%">
                                                    <BarChart data={[
                                                        { name: 'Completion', rate: prData.overallCompletionRate ?? prData.overallOnTimeRate ?? 0, fill: '#05cd99' },
                                                        { name: 'On-Time', rate: prData.overallOnTimeRate ?? 0, fill: '#0284c7' },
                                                        { name: 'SLA Breach', rate: prData.overallSlaBreachRate ?? 0, fill: '#ee5d50' },
                                                        { name: 'Rework', rate: prData.overallReworkRate ?? 0, fill: '#ffb547' },
                                                    ]} margin={{ top: 10, right: 10, left: -15, bottom: 5 }}>
                                                        <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                                                        <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                                                        <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} unit="%" />
                                                        <Tooltip formatter={(val: any) => [`${val}%`, 'Rate']} />
                                                        <Bar dataKey="rate" radius={[4, 4, 0, 0]}>
                                                            {[
                                                                <Cell key="c0" fill="#05cd99" />,
                                                                <Cell key="c1" fill="#0284c7" />,
                                                                <Cell key="c2" fill="#ee5d50" />,
                                                                <Cell key="c3" fill="#ffb547" />
                                                            ]}
                                                        </Bar>
                                                    </BarChart>
                                                </ResponsiveContainer>
                                            </div>
                                        </div>

                                        <div className="card">
                                            <div className="card-header-layout">
                                                <h4 style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>Employee Performance Comparison</h4>
                                                <span className="report-pill blue">On-Time vs Completion</span>
                                            </div>
                                            <div className="report-chart-box">
                                                <ResponsiveContainer width="100%" height="100%">
                                                    <BarChart data={prData.employeeBreakdown?.slice(0, 6).map((e: any) => ({
                                                        name: (e.employeeName || 'Employee').split(' ')[0],
                                                        'Completion %': e.completionRate || 0,
                                                        'On-Time %': e.onTimeRate || 0,
                                                    })) || []} margin={{ top: 10, right: 10, left: -15, bottom: 5 }}>
                                                        <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                                                        <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                                                        <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} unit="%" />
                                                        <Tooltip formatter={(val: any) => [`${val}%`, 'Rate']} />
                                                        <Legend wrapperStyle={{ fontSize: 11, paddingTop: 4 }} />
                                                        <Bar dataKey="Completion %" fill="#05cd99" radius={[4, 4, 0, 0]} />
                                                        <Bar dataKey="On-Time %" fill="#4318ff" radius={[4, 4, 0, 0]} />
                                                    </BarChart>
                                                </ResponsiveContainer>
                                            </div>
                                        </div>
                                    </div>
                                </>
                            )}

                        </>
                    )}
                    </div>
                    <div className="report-two-col-right">
                    {prData && !prError && !prNoRecords && (
                        <>
                            {!selectedPrEmp && (
                                    <div className="stats-row stats-row-5" style={{ marginTop: 16 }}>
                                        <StatusCard
                                            icon={<BarChart3 size={18} />}
                                            variant="teal"
                                            label="1. COMPLETION RATE"
                                            value={`${prData.overallCompletionRate ?? prData.overallOnTimeRate ?? 0}%`}
                                            subtext="Completed vs assigned"
                                        />
                                        <StatusCard
                                            icon={<CheckCircle2 size={18} />}
                                            variant="success"
                                            label="2. ON-TIME RATE"
                                            value={`${prData.overallOnTimeRate ?? 0}%`}
                                            subtext="Delivered by deadline"
                                        />
                                        <StatusCard
                                            icon={<AlertCircle size={18} />}
                                            variant="danger"
                                            label="3. SLA BREACH RATE"
                                            value={`${prData.overallSlaBreachRate ?? 0}%`}
                                            subtext="Missed SLA window"
                                        />
                                        <StatusCard
                                            icon={<RotateCcw size={18} />}
                                            variant="warning"
                                            label="4. REWORK RATE"
                                            value={`${prData.overallReworkRate ?? 0}%`}
                                            subtext="Push-back / revised"
                                        />
                                        <StatusCard
                                            icon={<ClipboardList size={18} />}
                                            variant="teal"
                                            label="5. TOTAL COMPLETED"
                                            value={prData.totalCompletedTasks}
                                            subtext="Finished output"
                                        />
                                    </div>
                            )}
                            {/* All Employees Breakdown Table */}
                            <div className="card" style={{ marginTop: 16 }}>
                                <div className="card-header-layout">
                                    <div>
                                        <h4 style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>Employee Breakdown &amp; 5 KPIs ({prData.period})</h4>
                                        <p style={{ margin: '3px 0 0', fontSize: 12, color: 'var(--text-secondary)' }}>
                                            Click any employee to view their individual progress over time.
                                        </p>
                                    </div>
                                    <span className="report-pill blue">{prData.employeeBreakdown?.length || 0} employees</span>
                                </div>
                                {prData.employeeBreakdown && prData.employeeBreakdown.length > 0 ? (
                                    <>
                                        <div className="report-table-scroll-wrapper">
                                            <table className="table-card-data-table report-data-table" style={{ width: '100%', minWidth: 980 }}>
                                                <thead>
                                                    <tr>
                                                        <th>Employee</th>
                                                        <th>Department</th>
                                                        <th>Role</th>
                                                        <th style={{ textAlign: 'center' }}>Assigned</th>
                                                        <th style={{ textAlign: 'center' }}>Completed</th>
                                                        <th style={{ textAlign: 'center' }}>Completion Rate</th>
                                                        <th style={{ textAlign: 'center' }}>On-Time Rate</th>
                                                        <th style={{ textAlign: 'center' }}>SLA Breach Rate</th>
                                                        <th style={{ textAlign: 'center' }}>Rework Rate</th>
                                                        <th style={{ textAlign: 'center' }}>Individual Deep-Dive</th>
                                                    </tr>
                                                </thead>
                                                <tbody>
                                                    {pagedPrEmp.map((kpi: any) => {
                                                        const isSelected = selectedPrEmpId === kpi.employeeId;
                                                        const completionRate = kpi.completionRate ?? 0;
                                                        const onTimeRate = kpi.onTimeRate ?? 0;
                                                        const breachRate = kpi.slaBreachRate ?? 0;
                                                        const reworkRate = kpi.reworkRate ?? 0;
                                                        return (
                                                            <tr key={kpi.employeeId} style={{
                                                                borderBottom: '1px solid var(--border)',
                                                                backgroundColor: isSelected ? 'rgba(67, 24, 255, 0.05)' : undefined
                                                            }}>
                                                                <td style={{ padding: '8px 10px', fontWeight: 600 }}>
                                                                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                                                        <UserCheck size={14} style={{ color: isSelected ? '#4318ff' : 'var(--text-secondary)' }} />
                                                                        {kpi.employeeName}
                                                                    </span>
                                                                </td>
                                                                <td style={{ padding: '8px 10px', color: 'var(--text-secondary)', fontSize: 12 }}>{kpi.department}</td>
                                                                <td style={{ padding: '8px 10px', fontSize: 12 }}>{kpi.role}</td>
                                                                <td style={{ padding: '8px 10px', textAlign: 'center', fontWeight: 600 }}>{kpi.totalAssigned}</td>
                                                                <td style={{ padding: '8px 10px', textAlign: 'center', color: 'var(--status-active)', fontWeight: 600 }}>{kpi.totalCompleted}</td>
                                                                <td style={{ padding: '8px 10px', textAlign: 'center' }}>
                                                                    <span className={`report-pill ${completionRate >= 80 ? 'success' : 'warning'}`}>
                                                                        {completionRate}%
                                                                    </span>
                                                                </td>
                                                                <td style={{ padding: '8px 10px', textAlign: 'center' }}>
                                                                    <span className={`report-pill ${onTimeRate >= 80 ? 'success' : onTimeRate >= 50 ? 'warning' : 'danger'}`}>
                                                                        {onTimeRate}%
                                                                    </span>
                                                                </td>
                                                                <td style={{ padding: '8px 10px', textAlign: 'center' }}>
                                                                    <span className={`report-pill ${breachRate > 0 ? 'danger' : 'neutral'}`}>
                                                                        {breachRate}%
                                                                    </span>
                                                                </td>
                                                                <td style={{ padding: '8px 10px', textAlign: 'center' }}>
                                                                    <span className={`report-pill ${reworkRate > 0 ? 'warning' : 'neutral'}`}>
                                                                        {reworkRate}%
                                                                    </span>
                                                                </td>
                                                                <td style={{ padding: '8px 10px', textAlign: 'center' }}>
                                                                    <button
                                                                        className="btn btn-secondary btn-sm"
                                                                        style={{
                                                                            padding: '3px 8px', fontSize: 11,
                                                                            background: isSelected ? 'var(--teal, #00A99D)' : undefined,
                                                                            borderColor: isSelected ? 'var(--teal, #00A99D)' : undefined,
                                                                            color: isSelected ? '#fff' : undefined
                                                                        }}
                                                                        onClick={() => setSelectedPrEmpId(isSelected ? '' : kpi.employeeId)}
                                                                    >
                                                                        {isSelected ? '✓ Viewing' : '🔍 Deep-Dive'}
                                                                    </button>
                                                                </td>
                                                            </tr>
                                                        );
                                                    })}
                                                </tbody>
                                            </table>
                                        </div>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 14px', borderTop: '1px solid var(--border)', flexWrap: 'wrap', gap: 8 }}>
                                            <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                                                Showing {Math.min((prEmpPage - 1) * REPORT_PAGE_SIZE + 1, prData.employeeBreakdown.length)}–{Math.min(prEmpPage * REPORT_PAGE_SIZE, prData.employeeBreakdown.length)} of {prData.employeeBreakdown.length} records
                                            </span>
                                            <Pagination
                                                currentPage={prEmpPage}
                                                totalPages={totalPrEmpPages}
                                                onPageChange={setPrEmpPage}
                                            />
                                        </div>
                                    </>
                                ) : (
                                    <div className="empty-state" style={{ padding: '32px 0' }}>
                                        <CheckCircle2 size={22} />
                                        <p>No completed tasks found for the selected criteria.</p>
                                    </div>
                                )}
                            </div>
                        </>
                    )}
                    </div>
                </div>
            )}

            {/* 5. DMS Delivery Analytics & SLA Batch Performance (Integration 3) */}
            {reportSubTab === 'dms-performance' && (
                <div className="report-two-col-grid">
                    <div className="report-two-col-left">
                    <div className="card report-filter-card">
                        <div className="report-section-header">
                            <div className="report-section-title-group">
                                <div className="report-header-icon-box indigo">
                                    <Truck size={18} />
                                </div>
                                <div>
                                    <h3 className="report-section-title">
                                        DMS Delivery Completion &amp; SLA Performance Analytics
                                    </h3>
                                    <p className="report-section-subtitle">
                                        Consolidated SLA performance metrics, courier on-time delivery rates, and batch completion logs imported from the Delivery Management System.
                                    </p>
                                </div>
                            </div>
                        </div>
                        <div className="report-filter-bar">
                            <div className="report-filter-fields" style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                                <div className="field" style={{ minWidth: 200 }}>
                                    <label style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>
                                        Driver / Courier Filter
                                    </label>
                                    <select
                                        className="report-select"
                                        value={dmsDriverFilter}
                                        onChange={e => setDmsDriverFilter(e.target.value)}
                                        style={{ width: '100%', height: 34, fontSize: 12.5 }}
                                    >
                                        <option value="">All Drivers / Couriers</option>
                                        {dmsDriverBreakdown.map(d => {
                                            const driverInfo = formatDriverDisplay(d.driverName, d.driverId, d.driverIsActive);
                                            const inactiveSuffix = driverInfo.isInactive ? ' [Inactive]' : '';
                                            return (
                                                <option key={d.driverId} value={d.driverId}>
                                                    {driverInfo.displayText}{inactiveSuffix} ({d.total} deliveries • {d.onTimeRate}% on-time)
                                                </option>
                                            );
                                        })}
                                    </select>
                                </div>
                                <div className="field" style={{ minWidth: 240 }}>
                                    <label style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>
                                        Search Records
                                    </label>
                                    <div style={{ position: 'relative' }}>
                                        <Search size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                                        <input
                                            type="text"
                                            className="report-input"
                                            placeholder="Search Waybill, Driver Name/ID, Task ID..."
                                            value={dmsPerfSearch}
                                            onChange={e => { setDmsPerfSearch(e.target.value); setDmsPerfPage(1); }}
                                            style={{ paddingLeft: 30, height: 34, fontSize: 12.5, width: '100%' }}
                                        />
                                    </div>
                                </div>
                            </div>
                            <div className="report-filter-actions-right" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <button
                                    className="btn btn-secondary"
                                    onClick={() => fetchDmsPerfData(dmsDriverFilter)}
                                    disabled={dmsPerfLoading}
                                    title="Refresh latest DMS performance sync"
                                    style={{ height: 34, display: 'inline-flex', alignItems: 'center', gap: 6 }}
                                >
                                    <RefreshCw size={14} className={dmsPerfLoading ? 'spin' : ''} />
                                    <span>{dmsPerfLoading ? 'Syncing...' : 'Refresh Sync'}</span>
                                </button>
                                {dmsPerfData?.records && dmsPerfData.records.length > 0 && (
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                        <select
                                            className="report-select"
                                            value={dmsExportFormat}
                                            onChange={e => setDmsExportFormat(e.target.value as 'Csv' | 'Excel')}
                                            style={{ width: 130, height: 34, fontSize: 12.5 }}
                                        >
                                            <option value="Csv">📝 CSV (.csv)</option>
                                            <option value="Excel">📊 Excel (.xlsx)</option>
                                        </select>
                                        <button
                                            className="btn"
                                            onClick={() => handleDmsPerfExport(dmsExportFormat)}
                                            style={{ height: 34, display: 'inline-flex', alignItems: 'center', gap: 6 }}
                                        >
                                            <Download size={14} /> Export
                                        </button>
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>


                    {/* Charts Grid */}
                    {dmsPerfData?.records && dmsPerfData.records.length > 0 && (
                        <div className="report-charts-grid" style={{ marginTop: 16 }}>
                            <div className="card">
                                <div className="card-header-layout">
                                    <h4 style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>SLA Compliance Ratio</h4>
                                    <span className="report-pill teal">Field SLA Performance</span>
                                </div>
                                <div className="report-chart-box">
                                    <ResponsiveContainer width="100%" height="100%">
                                        <PieChart>
                                            <Pie
                                                data={[
                                                    { name: 'On-Time (SLA Met)', value: dmsPerfData.onTimeCount || 0 },
                                                    { name: 'Late (SLA Missed)', value: dmsPerfData.lateCount || 0 },
                                                ]}
                                                cx="50%"
                                                cy="50%"
                                                innerRadius={55}
                                                outerRadius={80}
                                                paddingAngle={4}
                                                dataKey="value"
                                            >
                                                <Cell fill="#05cd99" />
                                                <Cell fill="#ee5d50" />
                                            </Pie>
                                            <Tooltip formatter={(val: any) => [`${val} shipments`, 'Count']} />
                                            <Legend verticalAlign="bottom" height={36} />
                                        </PieChart>
                                    </ResponsiveContainer>
                                </div>
                            </div>

                            <div className="card">
                                <div className="card-header-layout">
                                    <h4 style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>Courier SLA Comparison</h4>
                                    <span className="report-pill blue">Top Couriers</span>
                                </div>
                                <div className="report-chart-box">
                                    <ResponsiveContainer width="100%" height="100%">
                                        <BarChart
                                            data={dmsDriverBreakdown.slice(0, 7).map(d => {
                                                const driverInfo = formatDriverDisplay(d.driverName, d.driverId, d.driverIsActive);
                                                return {
                                                    name: driverInfo.displayText.length > 18 ? driverInfo.displayText.substring(0, 16) + '..' : driverInfo.displayText,
                                                    fullName: driverInfo.displayText,
                                                    'On-Time': d.onTime,
                                                    'Late': d.late,
                                                };
                                            })}
                                            margin={{ top: 10, right: 10, left: -15, bottom: 5 }}
                                        >
                                            <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                                            <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                                            <YAxis tick={{ fontSize: 11 }} />
                                            <Tooltip />
                                            <Legend />
                                            <Bar dataKey="On-Time" fill="#05cd99" radius={[4, 4, 0, 0]} />
                                            <Bar dataKey="Late" fill="#ee5d50" radius={[4, 4, 0, 0]} />
                                        </BarChart>
                                    </ResponsiveContainer>
                                </div>
                            </div>
                        </div>
                    )}

                    </div>
                    <div className="report-two-col-right">
                    {dmsPerfData && (
                    <div className="stats-row stats-row-4" style={{ marginTop: 16 }}>
                        <StatusCard
                            icon={<Truck size={18} />}
                            variant="teal"
                            label="TOTAL DELIVERIES"
                            value={dmsPerfData?.totalDeliveries ?? 0}
                            subtext="Batch-synced records"
                        />
                        <StatusCard
                            icon={<CheckCircle2 size={18} />}
                            variant="success"
                            label="OVERALL ON-TIME RATE"
                            value={`${dmsPerfData?.onTimePercentage ?? 0}%`}
                            subtext="SLA compliance score"
                        />
                        <StatusCard
                            icon={<CheckCircle2 size={18} />}
                            variant="success"
                            label="ON-TIME SHIPMENTS"
                            value={dmsPerfData?.onTimeCount ?? 0}
                            subtext="Delivered within SLA target"
                        />
                        <StatusCard
                            icon={<AlertCircle size={18} />}
                            variant="danger"
                            label="SLA BREACHES (LATE)"
                            value={dmsPerfData?.lateCount ?? 0}
                            subtext="Exceeded SLA target"
                        />
                    </div>
                    )}
                    {/* Table 1: Driver SLA Compliance Breakdown */}
                    {dmsDriverBreakdown.length > 0 && (
                        <div className="card" style={{ marginTop: 16 }}>
                            <div className="card-header-layout">
                                <div>
                                    <h4 style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>Courier / Driver SLA Compliance Breakdown</h4>
                                    <p style={{ margin: '3px 0 0', fontSize: 12, color: 'var(--text-secondary)' }}>
                                        Per-driver delivery completion rate, on-time SLA adherence, and performance ranking. Click a driver row to filter records.
                                    </p>
                                </div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                    {dmsDriverFilter && (
                                        <button
                                            type="button"
                                            className="btn btn-sm btn-secondary"
                                            onClick={() => { setDmsDriverFilter(''); setDmsPerfPage(1); }}
                                            style={{ fontSize: 11, padding: '3px 8px', height: 26 }}
                                        >
                                            Clear Driver Filter
                                        </button>
                                    )}
                                    <span className="report-pill blue">{dmsDriverBreakdown.length} Couriers</span>
                                </div>
                            </div>
                            <div className="report-table-scroll-wrapper">
                                <table className="table-card-data-table report-data-table" style={{ width: '100%', minWidth: 800 }}>
                                    <thead>
                                        <tr>
                                            <th>Courier / Driver</th>
                                            <th style={{ textAlign: 'center' }}>Total Deliveries</th>
                                            <th style={{ textAlign: 'center' }}>On-Time (SLA Met)</th>
                                            <th style={{ textAlign: 'center' }}>Late (SLA Missed)</th>
                                            <th style={{ textAlign: 'center' }}>On-Time Rate (%)</th>
                                            <th style={{ textAlign: 'center' }}>SLA Performance Tier</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {dmsDriverBreakdown.map(d => {
                                            const isTop = d.onTimeRate >= 95;
                                            const isGood = d.onTimeRate >= 80 && d.onTimeRate < 95;
                                            const driverInfo = formatDriverDisplay(d.driverName, d.driverId, d.driverIsActive);
                                            const pairedInfo = formatDriverDisplayShared(d.driverName, d.driverId, d.driverIsActive, { layout: 'id-first' });
                                            const isSelected = dmsDriverFilter === d.driverId;
                                            return (
                                                <tr
                                                    key={d.driverId}
                                                    tabIndex={0}
                                                    role="button"
                                                    aria-label={`Filter by driver ${driverInfo.displayText}`}
                                                    onClick={() => {
                                                        setDmsDriverFilter(prev => prev === d.driverId ? '' : d.driverId);
                                                        setDmsPerfPage(1);
                                                    }}
                                                    onKeyDown={(e) => {
                                                        if (e.key === 'Enter' || e.key === ' ') {
                                                            e.preventDefault();
                                                            setDmsDriverFilter(prev => prev === d.driverId ? '' : d.driverId);
                                                            setDmsPerfPage(1);
                                                        }
                                                    }}
                                                    style={{
                                                        borderBottom: '1px solid var(--border)',
                                                        cursor: 'pointer',
                                                        backgroundColor: isSelected ? 'rgba(67, 24, 255, 0.08)' : undefined,
                                                        outline: isSelected ? '1px solid #4318ff' : undefined,
                                                        transition: 'background-color 0.15s ease',
                                                    }}
                                                    className={`dms-driver-row ${isSelected ? 'selected' : ''}`}
                                                >
                                                    <td style={{ padding: '8px 10px', fontWeight: 600, color: 'var(--text-primary)' }}>
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                                            <Truck size={14} style={{ color: isSelected ? '#00A99D' : '#4318ff', flexShrink: 0 }} />
                                                            <span data-testid={`dms-driver-breakdown-${d.driverId}`}>
                                                                <span className="dms-paired-driver-text">{pairedInfo.displayText}</span>
                                                                <span className="dms-legacy-driver-text" style={{ display: 'none' }}>{driverInfo.displayText}</span>
                                                            </span>
                                                            {driverInfo.isInactive && (
                                                                <span className="report-pill danger" style={{ fontSize: 10, padding: '1px 5px', fontWeight: 600 }} title="Driver account is inactive">
                                                                    [Inactive]
                                                                </span>
                                                            )}
                                                            {isSelected && (
                                                                <span className="report-pill teal" style={{ fontSize: 10, padding: '1px 6px', fontWeight: 600, marginLeft: 4 }}>
                                                                    Active Filter
                                                                </span>
                                                            )}
                                                        </div>
                                                    </td>
                                                    <td style={{ padding: '8px 10px', textAlign: 'center', fontWeight: 600 }}>{d.total}</td>
                                                    <td style={{ padding: '8px 10px', textAlign: 'center', color: 'var(--status-active)', fontWeight: 600 }}>{d.onTime}</td>
                                                    <td style={{ padding: '8px 10px', textAlign: 'center', color: d.late > 0 ? 'var(--status-failed)' : 'var(--text-muted)', fontWeight: 600 }}>{d.late}</td>
                                                    <td style={{ padding: '8px 10px', textAlign: 'center', fontWeight: 700 }}>
                                                        {d.onTimeRate}%
                                                    </td>
                                                    <td style={{ padding: '8px 10px', textAlign: 'center' }}>
                                                        <span className={`report-pill ${isTop ? 'success' : isGood ? 'blue' : 'danger'}`}>
                                                            {isTop ? '🌟 95%+ High Performer' : isGood ? '✅ SLA Target Met' : '⚠️ Action Needed'}
                                                        </span>
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    )}

                    </div>
                    {/* Table 2: DMS Batch Completed Deliveries Log */}
                    <div className="card report-full-width-span">
                        <div className="card-header-layout">
                            <div>
                                <h4 style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>DMS Batch Delivery Completion Records</h4>
                                <p style={{ margin: '3px 0 0', fontSize: 12, color: 'var(--text-secondary)' }}>
                                    Live stream of delivery completion records exported from DMS with timestamps and SLA verdicts. Click a record to open task details.
                                </p>
                            </div>
                            <span className="report-pill teal">{dmsFilteredRecords.length} Records</span>
                        </div>

                        {dmsFilteredRecords.length > 0 ? (
                            <>
                                <div className="report-table-scroll-wrapper">
                                    <table className="table-card-data-table report-data-table" style={{ width: '100%', minWidth: 900 }}>
                                        <thead>
                                            <tr>
                                                <th>Waybill Number</th>
                                                <th>Courier / Driver</th>
                                                <th>STARS Task ID</th>
                                                <th>Completion Timestamp</th>
                                                <th>SLA Target Timestamp</th>
                                                <th style={{ textAlign: 'center' }}>SLA Result</th>
                                                <th style={{ textAlign: 'right' }}>Action</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {pagedDmsRecords.map(r => {
                                                const hasTaskId = Boolean(r.starsTaskId && r.starsTaskId !== '00000000-0000-0000-0000-000000000000');
                                                const handleRecordClick = () => {
                                                    if (hasTaskId && onViewTask) {
                                                        onViewTask(r.starsTaskId!);
                                                    } else {
                                                        window.dispatchEvent(new CustomEvent('stars:navigate-dms-tracker', {
                                                            detail: { waybillNo: r.waybillNo }
                                                        }));
                                                        if (onNavigateToTab) {
                                                            onNavigateToTab('dms');
                                                        }
                                                    }
                                                };
                                                return (
                                                    <tr
                                                        key={r.waybillNo}
                                                        tabIndex={0}
                                                        role="button"
                                                        aria-label={hasTaskId ? `View STARS task details for waybill ${r.waybillNo}` : `Track delivery in DMS for waybill ${r.waybillNo}`}
                                                        onClick={handleRecordClick}
                                                        onKeyDown={(e) => {
                                                            if (e.key === 'Enter' || e.key === ' ') {
                                                                e.preventDefault();
                                                                handleRecordClick();
                                                            }
                                                        }}
                                                        style={{
                                                            borderBottom: '1px solid var(--border)',
                                                            cursor: 'pointer',
                                                        }}
                                                        className="dms-completion-row clickable-row"
                                                        data-testid={`dms-record-row-${r.waybillNo}`}
                                                    >
                                                        <td style={{ padding: '8px 10px' }}>
                                                            <span
                                                                onClick={(e) => {
                                                                    e.stopPropagation();
                                                                    handleCopyWaybill(r.waybillNo);
                                                                }}
                                                                title="Click to copy Waybill"
                                                                style={{
                                                                    fontFamily: 'monospace',
                                                                    fontWeight: 700,
                                                                    fontSize: 12,
                                                                    color: '#4318ff',
                                                                    background: '#eff6ff',
                                                                    padding: '3px 8px',
                                                                    borderRadius: 4,
                                                                    cursor: 'pointer',
                                                                    display: 'inline-flex',
                                                                    alignItems: 'center',
                                                                    gap: 4
                                                                }}
                                                            >
                                                                {dmsCopiedWb === r.waybillNo ? <Check size={11} style={{ color: 'var(--status-active)' }} /> : <Copy size={11} />}
                                                                {r.waybillNo}
                                                            </span>
                                                        </td>
                                                        <td style={{ padding: '8px 10px', fontSize: 12, fontWeight: 600, color: 'var(--text-primary)' }}>
                                                            {(() => {
                                                                const driverInfo = formatDriverDisplay(r.driverName, r.driverId, r.driverIsActive);
                                                                const pairedInfo = formatDriverDisplayShared(r.driverName, r.driverId, r.driverIsActive, { layout: 'id-first' });
                                                                return (
                                                                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }} data-testid={`dms-record-driver-${r.waybillNo}`}>
                                                                        <span className="dms-paired-driver-text">{pairedInfo.displayText}</span>
                                                                        <span className="dms-legacy-driver-text" style={{ display: 'none' }}>{driverInfo.displayText}</span>
                                                                        {driverInfo.isInactive && (
                                                                            <span className="report-pill danger" style={{ fontSize: 10, padding: '1px 5px', fontWeight: 600 }} title="Driver account is inactive">
                                                                                [Inactive]
                                                                            </span>
                                                                        )}
                                                                    </span>
                                                                );
                                                            })()}
                                                        </td>
                                                        <td style={{ padding: '8px 10px', fontSize: 11, fontFamily: 'monospace', color: 'var(--text-secondary)' }}>
                                                            {hasTaskId ? (
                                                                <a
                                                                    href={`/OpAdmin_Dashboard?taskId=${r.starsTaskId}`}
                                                                    className="dms-task-link"
                                                                    data-testid={`dms-task-link-${r.waybillNo}`}
                                                                    onClick={(e) => {
                                                                        if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.button === 0) {
                                                                            e.preventDefault();
                                                                            e.stopPropagation();
                                                                            onViewTask?.(r.starsTaskId!);
                                                                        }
                                                                    }}
                                                                    style={{
                                                                        background: '#f8fafc',
                                                                        padding: '2px 6px',
                                                                        borderRadius: 4,
                                                                        border: '1px solid var(--border)',
                                                                        color: '#4318ff',
                                                                        textDecoration: 'none',
                                                                        display: 'inline-flex',
                                                                        alignItems: 'center',
                                                                        gap: 4,
                                                                        fontWeight: 600,
                                                                    }}
                                                                    title="Open STARS Task Details (middle-click or right-click to open in new tab)"
                                                                >
                                                                    <span>#{r.starsTaskId!.slice(0, 8)}…</span>
                                                                    <ExternalLink size={10} style={{ opacity: 0.7 }} />
                                                                </a>
                                                            ) : (
                                                                '—'
                                                            )}
                                                        </td>
                                                        <td style={{ padding: '8px 10px', fontSize: 12, color: 'var(--text-primary)', whiteSpace: 'nowrap' }}>
                                                            {r.completedAt ? new Date(r.completedAt).toLocaleString('en-US', {
                                                                month: 'short',
                                                                day: 'numeric',
                                                                year: 'numeric',
                                                                hour: '2-digit',
                                                                minute: '2-digit',
                                                            }) : '—'}
                                                        </td>
                                                        <td style={{ padding: '8px 10px', fontSize: 12, color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                                                            {r.slaTargetAt ? new Date(r.slaTargetAt).toLocaleString('en-US', {
                                                                month: 'short',
                                                                day: 'numeric',
                                                                year: 'numeric',
                                                                hour: '2-digit',
                                                                minute: '2-digit',
                                                            }) : '—'}
                                                        </td>
                                                        <td style={{ padding: '8px 10px', textAlign: 'center' }}>
                                                            <span className={`report-pill ${r.isOnTime ? 'success' : 'danger'}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                                                {r.isOnTime ? <><CheckCircle2 size={11} /> On-Time (SLA Met)</> : <><AlertCircle size={11} /> Late (SLA Missed)</>}
                                                            </span>
                                                        </td>
                                                        <td style={{ padding: '8px 10px', textAlign: 'right' }}>
                                                            {hasTaskId ? (
                                                                <a
                                                                    href={`/OpAdmin_Dashboard?taskId=${r.starsTaskId}`}
                                                                    className="btn btn-sm btn-secondary"
                                                                    data-testid={`dms-view-task-btn-${r.waybillNo}`}
                                                                    onClick={(e) => {
                                                                        if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.button === 0) {
                                                                            e.preventDefault();
                                                                            e.stopPropagation();
                                                                            onViewTask?.(r.starsTaskId!);
                                                                        }
                                                                    }}
                                                                    style={{
                                                                        fontSize: 11,
                                                                        padding: '3px 8px',
                                                                        height: 26,
                                                                        display: 'inline-flex',
                                                                        alignItems: 'center',
                                                                        gap: 4,
                                                                        textDecoration: 'none'
                                                                    }}
                                                                    title="Open Task Details"
                                                                >
                                                                    <span>View Task</span>
                                                                    <ChevronRight size={12} />
                                                                </a>
                                                            ) : (
                                                                <button
                                                                    type="button"
                                                                    className="btn btn-sm btn-secondary"
                                                                    data-testid={`dms-view-task-btn-${r.waybillNo}`}
                                                                    onClick={(e) => {
                                                                        e.stopPropagation();
                                                                        window.dispatchEvent(new CustomEvent('stars:navigate-dms-tracker', {
                                                                            detail: { waybillNo: r.waybillNo }
                                                                        }));
                                                                        if (onNavigateToTab) {
                                                                            onNavigateToTab('dms');
                                                                        }
                                                                    }}
                                                                    style={{
                                                                        fontSize: 11,
                                                                        padding: '3px 8px',
                                                                        height: 26,
                                                                        display: 'inline-flex',
                                                                        alignItems: 'center',
                                                                        gap: 4,
                                                                    }}
                                                                    title="Track in DMS"
                                                                >
                                                                    <span>Track in DMS</span>
                                                                    <ChevronRight size={12} />
                                                                </button>
                                                            )}
                                                        </td>
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                </div>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 14px', borderTop: '1px solid var(--border)', flexWrap: 'wrap', gap: 8 }}>
                                    <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                                        Showing {Math.min((dmsPerfPage - 1) * REPORT_PAGE_SIZE + 1, dmsFilteredRecords.length)}–{Math.min(dmsPerfPage * REPORT_PAGE_SIZE, dmsFilteredRecords.length)} of {dmsFilteredRecords.length} records
                                    </span>
                                    <Pagination
                                        currentPage={dmsPerfPage}
                                        totalPages={totalDmsPerfPages}
                                        onPageChange={setDmsPerfPage}
                                    />
                                </div>
                            </>
                        ) : (
                            <div className="report-empty-state" style={{ padding: '36px 0' }}>
                                <Truck size={28} style={{ color: 'var(--text-muted)' }} />
                                <p style={{ fontWeight: 600, margin: '8px 0 2px' }}>No DMS Delivery Records Found</p>
                                <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                                    When DMS sends batch delivery completion data, records will be compiled and displayed here automatically.
                                </span>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* 5. Financial Report (FOMS) */}
            {reportSubTab === 'foms-export' && (
                <div className="report-two-col-grid">
                    <div className="report-two-col-left">
                    <div className="card report-filter-card">
                        <div className="report-section-header">
                            <div className="report-section-title-group">
                                <div className="report-header-icon-box emerald">
                                    <DollarSign size={18} />
                                </div>
                                <div>
                                    <h3 className="report-section-title">
                                        Financial Report &amp; FOMS Ledger
                                    </h3>
                                    <p className="report-section-subtitle">
                                        Speedex Operations &amp; Field Operations Management System (FOMS) ledger. Track billed charges, collections, outstanding balances, and invoice settlements.
                                    </p>
                                </div>
                            </div>
                            <span className="report-pill blue">FOMS Financial Ledger</span>
                        </div>
                        <div className="report-filter-bar" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                            <div className="report-filter-fields" style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end' }}>
                                <DateRangeEngineField
                                    dateRangeStart={fomsFilter.dateRangeStart}
                                    dateRangeEnd={fomsFilter.dateRangeEnd}
                                    onChange={(start, end) => setFomsFilter(prev => ({ ...prev, dateRangeStart: start, dateRangeEnd: end }))}
                                    showFiscalYear={false}
                                    activeChunk={fomsChunk}
                                    onChunkChange={handleFomsChunkChange}
                                    yearType={fomsYearType}
                                    onYearTypeChange={handleFomsYearTypeChange}
                                />
                                <div className="field" style={{ minWidth: 170, flex: '1 1 170px' }}>
                                    <label>Department</label>
                                    <select className="report-select"
                                        value={fomsFilter.departmentId}
                                        onChange={e => setFomsFilter(prev => ({ ...prev, departmentId: e.target.value }))}>
                                        <option value="">All Departments</option>
                                        {departments.map(d => (
                                             <option key={d.id} value={d.id}>{d.name}</option>
                                        ))}
                                    </select>
                                </div>
                                <div className="field" style={{ minWidth: 150, flex: '1 1 150px' }}>
                                    <label>Invoice Status</label>
                                    <select className="report-select"
                                        value={fomsFilter.status}
                                        onChange={e => setFomsFilter(prev => ({ ...prev, status: e.target.value }))}>
                                        <option value="All">All Invoices</option>
                                        <option value="Paid">Paid</option>
                                        <option value="Pending">Pending</option>
                                        <option value="Overdue">Overdue</option>
                                    </select>
                                </div>
                            </div>

                            {/* Bottom row: Accounting Cycle on far left, Export & Generate on far right */}
                            <div className="report-foms-bottom-row">
                                <div className="field fiscal-toggle-field" style={{ margin: 0 }}>
                                    <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em', margin: '0 0 4px 0' }}>
                                        Accounting Cycle
                                    </label>
                                    <div className="fiscal-toggle-pill-group">
                                        <button
                                            type="button"
                                            className={`fiscal-toggle-btn${fomsYearType === 'Calendar' ? ' active' : ''}`}
                                            onClick={() => handleFomsYearTypeChange('Calendar')}
                                            title="Standard Calendar: Jan 1 – Dec 31"
                                        >
                                            <Calendar size={15} />
                                            <span>Calendar Year</span>
                                        </button>
                                        <button
                                            type="button"
                                            className={`fiscal-toggle-btn${fomsYearType === 'Fiscal' ? ' active' : ''}`}
                                            onClick={() => handleFomsYearTypeChange('Fiscal')}
                                            title="Speedex Accounting Year: Oct 1 – Sep 30"
                                        >
                                            <Building size={15} />
                                            <span>Fiscal Year (Speedex)</span>
                                        </button>
                                    </div>
                                </div>

                                <div className="report-filter-actions-right" style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8 }}>
                                    {financialReport && (
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                            <select
                                                className="report-select"
                                                value={fomsExportFormat}
                                                onChange={e => setFomsExportFormat(e.target.value as 'Excel' | 'Pdf' | 'Csv' | 'TasksCsv')}
                                                style={{ width: 165, height: 34, fontSize: 12.5 }}
                                            >
                                                <option value="Excel">📊 Excel (.xlsx)</option>
                                                <option value="Pdf">📄 PDF (.pdf)</option>
                                                <option value="Csv">📝 CSV (.csv)</option>
                                                <option value="TasksCsv">📋 Field Tasks CSV</option>
                                            </select>
                                            <button
                                                className="btn"
                                                onClick={() => {
                                                    if (fomsExportFormat === 'TasksCsv') {
                                                        handleLegacyFomsTaskExport();
                                                    } else {
                                                        handleFinancialExport(fomsExportFormat);
                                                    }
                                                }}
                                                disabled={financialExporting}
                                                style={{ height: 34, display: 'inline-flex', alignItems: 'center', gap: 6 }}
                                                title="Export Financial Report"
                                            >
                                                {financialExporting ? <Loader2 size={14} className="spin" /> : <Download size={14} />}
                                                <span>{financialExporting ? 'Exporting...' : 'Export'}</span>
                                            </button>
                                        </div>
                                    )}
                                    <button className="btn btn-teal" onClick={handleFinancialGenerate} disabled={financialLoading} style={{ height: 34 }}>
                                        {financialLoading ? <><Loader2 size={14} className="spin" /> Generating...</> : <><Filter size={14} /> Generate Report</>}
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>

                    {financialError && (
                        <div className="card" style={{ marginTop: 16 }}>
                            <div className="empty-state">
                                <AlertCircle size={22} style={{ color: 'var(--danger)' }} />
                                <p>{financialError}</p>
                            </div>
                        </div>
                    )}

                    {financialNoRecords && (
                        <div className="card" style={{ marginTop: 16 }}>
                            <div className="report-empty-state">
                                <FileText size={22} />
                                <p>No financial records found for the selected criteria.</p>
                            </div>
                        </div>
                    )}

                    {financialReport && (
                        <>

                            {/* Visual Charts for Financial Report */}
                            <div className="report-charts-grid">
                                <div className="card">
                                    <div className="card-header-layout">
                                        <h4 style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>Revenue &amp; Collection Overview</h4>
                                        <span className="report-pill teal">Financial Volume</span>
                                    </div>
                                    <div className="report-chart-box">
                                        <ResponsiveContainer width="100%" height="100%">
                                            <BarChart data={[
                                                { name: 'Billed', amount: financialReport.totalBilled || 0, fill: '#0284c7' },
                                                { name: 'Collected', amount: financialReport.totalCollected || 0, fill: '#05cd99' },
                                                { name: 'Outstanding', amount: financialReport.totalOutstanding || 0, fill: '#ffb547' },
                                            ]} margin={{ top: 10, right: 10, left: -5, bottom: 5 }}>
                                                <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                                                <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                                                <YAxis tick={{ fontSize: 11 }} tickFormatter={(v) => `₱${(v/1000).toFixed(0)}k`} />
                                                <Tooltip formatter={(val: any) => [`₱${Number(val).toLocaleString()}`, 'Amount']} />
                                                <Bar dataKey="amount" radius={[4, 4, 0, 0]}>
                                                    {[
                                                        <Cell key="b0" fill="#0284c7" />,
                                                        <Cell key="b1" fill="#05cd99" />,
                                                        <Cell key="b2" fill="#ffb547" />
                                                    ]}
                                                </Bar>
                                            </BarChart>
                                        </ResponsiveContainer>
                                    </div>
                                </div>

                                <div className="card">
                                    <div className="card-header-layout">
                                        <h4 style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>Invoice Payment Status</h4>
                                        <span className="report-pill blue">Settlement Status</span>
                                    </div>
                                    <div className="report-chart-box">
                                        <ResponsiveContainer width="100%" height="100%">
                                            <PieChart>
                                                <Pie
                                                    data={[
                                                        { name: 'Paid', value: financialReport.paidInvoicesCount || (financialReport.invoices?.filter(i => i.paymentStatus === 'Paid').length) || 0 },
                                                        { name: 'Pending', value: financialReport.pendingInvoicesCount || (financialReport.invoices?.filter(i => i.paymentStatus === 'Pending').length) || 0 },
                                                        { name: 'Overdue', value: financialReport.overdueInvoicesCount || 0 },
                                                    ].filter(d => d.value > 0)}
                                                    cx="50%"
                                                    cy="43%"
                                                    innerRadius={40}
                                                    outerRadius={60}
                                                    paddingAngle={3}
                                                    dataKey="value"
                                                >
                                                    <Cell fill="#05cd99" />
                                                    <Cell fill="#ffb547" />
                                                    <Cell fill="#ee5d50" />
                                                </Pie>
                                                <Tooltip formatter={(val: any) => [`${val} invoices`, 'Count']} />
                                                <Legend wrapperStyle={{ fontSize: 11, paddingTop: 4 }} />
                                            </PieChart>
                                        </ResponsiveContainer>
                                    </div>
                                </div>
                            </div>

                        </>
                    )}
                    </div>
                    <div className="report-two-col-right">
                    {financialReport && (
                        <>
                            <div className="stats-row stats-row-5" style={{ marginTop: 16 }}>
                                <StatusCard
                                    icon={<DollarSign size={18} />}
                                    variant="teal"
                                    label="TOTAL BILLED"
                                    value={`₱${(financialReport.totalBilled || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
                                    subtext="Invoiced amount"
                                />
                                <StatusCard
                                    icon={<CheckCircle2 size={18} />}
                                    variant="success"
                                    label="TOTAL COLLECTED"
                                    value={`₱${(financialReport.totalCollected || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
                                    subtext="Received payments"
                                />
                                <StatusCard
                                    icon={<AlertCircle size={18} />}
                                    variant="warning"
                                    label="OUTSTANDING BALANCE"
                                    value={`₱${(financialReport.totalOutstanding || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
                                    subtext="Pending payment"
                                />
                                <StatusCard
                                    icon={<BarChart3 size={18} />}
                                    variant="success"
                                    label="COLLECTION RATE"
                                    value={`${financialReport.collectionRate.toFixed(1)}%`}
                                    subtext="Payment recovery"
                                />
                                <StatusCard
                                    icon={<FileText size={18} />}
                                    variant="teal"
                                    label="TOTAL INVOICES"
                                    value={financialReport.totalInvoices}
                                    subtext={`${financialReport.overdueInvoicesCount} overdue`}
                                />
                            </div>
                            <div className="card" style={{ marginTop: 16 }}>
                                <div className="card-header-layout">
                                    <h4 style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>Speedex Financial Invoices &amp; FOMS Ledger</h4>
                                    <span className="report-pill blue">{financialReport.invoices?.length || 0} Invoices</span>
                                </div>
                                {financialReport.invoices && financialReport.invoices.length > 0 ? (
                                    <>
                                        <div className="report-table-scroll-wrapper">
                                            <table className="table-card-data-table report-data-table" style={{ width: '100%', minWidth: 1050, borderCollapse: 'collapse' }}>
                                                <thead>
                                                    <tr>
                                                        <th>Invoice #</th>
                                                        <th>FOMS Ref</th>
                                                        <th>Client Account</th>
                                                        <th>Department</th>
                                                        <th>Billing Date</th>
                                                        <th>Due Date</th>
                                                        <th style={{ textAlign: 'right' }}>Amount Billed</th>
                                                        <th style={{ textAlign: 'right' }}>Amount Paid</th>
                                                        <th style={{ textAlign: 'right' }}>Balance</th>
                                                        <th style={{ textAlign: 'center' }}>Status</th>
                                                        <th>Method</th>
                                                    </tr>
                                                </thead>
                                                <tbody>
                                                    {pagedInvoices.map((inv) => (
                                                        <tr key={inv.invoiceNumber} style={{ borderBottom: '1px solid var(--border)' }}>
                                                            <td style={{ fontWeight: 600, fontFamily: 'monospace' }}>{inv.invoiceNumber}</td>
                                                            <td style={{ color: 'var(--text-secondary)', fontSize: 11.5 }}>{inv.fomsReference}</td>
                                                            <td>{inv.clientAccount}</td>
                                                            <td style={{ color: 'var(--text-secondary)', fontSize: 12 }}>{inv.department}</td>
                                                            <td style={{ fontSize: 12 }}>{formatReportDate(inv.billingDate)}</td>
                                                            <td style={{ fontSize: 12 }}>{formatReportDate(inv.dueDate)}</td>
                                                            <td style={{ textAlign: 'right', fontWeight: 600 }}>
                                                                ₱{inv.amountBilled.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                                            </td>
                                                            <td style={{ textAlign: 'right', color: 'var(--status-active)' }}>
                                                                ₱{inv.amountPaid.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                                            </td>
                                                            <td style={{ textAlign: 'right', color: inv.outstandingBalance > 0 ? 'var(--status-failed)' : 'var(--text-secondary)' }}>
                                                                ₱{inv.outstandingBalance.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                                            </td>
                                                            <td style={{ textAlign: 'center' }}>
                                                                <span className={`report-pill ${inv.paymentStatus === 'Paid' ? 'success' : inv.paymentStatus === 'Pending' ? 'warning' : 'danger'}`}>
                                                                    {inv.paymentStatus}
                                                                </span>
                                                            </td>
                                                            <td style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>{inv.paymentMethod}</td>
                                                        </tr>
                                                    ))}
                                                </tbody>
                                                <tfoot>
                                                    <tr style={{ background: 'var(--bg-secondary, #fafbfc)', borderTop: '2px solid var(--border)', fontWeight: 700 }}>
                                                        <td colSpan={6} style={{ padding: '8px 10px', textAlign: 'right' }}>Total ({financialReport.invoices.length} Invoices):</td>
                                                        <td style={{ padding: '8px 10px', textAlign: 'right', color: 'var(--primary)' }}>
                                                            ₱{(financialReport.totalBilled || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                                        </td>
                                                        <td style={{ padding: '8px 10px', textAlign: 'right', color: 'var(--status-active)' }}>
                                                            ₱{(financialReport.totalCollected || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                                        </td>
                                                        <td style={{ padding: '8px 10px', textAlign: 'right', color: (financialReport.totalOutstanding || 0) > 0 ? 'var(--status-failed)' : 'var(--text-secondary)' }}>
                                                            ₱{(financialReport.totalOutstanding || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                                        </td>
                                                        <td colSpan={2} style={{ padding: '8px 10px', textAlign: 'center', fontSize: 11.5, color: 'var(--text-secondary)' }}>
                                                            {financialReport.collectionRate?.toFixed(1)}% Collected
                                                        </td>
                                                    </tr>
                                                </tfoot>
                                            </table>
                                        </div>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 14px', borderTop: '1px solid var(--border)', flexWrap: 'wrap', gap: 8 }}>
                                            <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                                                Showing {Math.min((financialPage - 1) * REPORT_PAGE_SIZE + 1, financialReport.invoices.length)}–{Math.min(financialPage * REPORT_PAGE_SIZE, financialReport.invoices.length)} of {financialReport.invoices.length} records
                                            </span>
                                            <Pagination
                                                currentPage={financialPage}
                                                totalPages={totalFinancialPages}
                                                onPageChange={setFinancialPage}
                                            />
                                        </div>
                                    </>
                                ) : (
                                    <div className="empty-state" style={{ padding: '32px 0' }}>
                                        <CheckCircle2 size={22} />
                                        <p>No invoice records for selected criteria.</p>
                                    </div>
                                )}
                            </div>
                        </>
                    )}
                    </div>
                </div>
            )}
        </div>
    );
};

// --- Profile Tab --------------------------------------------------------------

function ProfileTab() {
    const { success, error } = useToast();
    const employeeId = getTabAuthItem('employeeId') ?? '';
    const firstName = getTabAuthItem('firstName') ?? '';
    const middleName = getTabAuthItem('middleName') ?? '';
    const lastName = getTabAuthItem('lastName') ?? '';
    const employeeNameStored = [firstName, middleName, lastName].filter(Boolean).join(' ');
    const profileRole = getTabAuthItem('userRole') || getTabAuthItem('role') || '';
    const displayProfileRole = profileRole === 'Manager' ? 'Manager' : 'Coordinator';
    const employeeContact = getTabAuthItem('contactNumber') ?? '';
    const storedEmail = getTabAuthItem('email') ?? '';

    // -- Profile edit state ---------------------------------------------------
    const [editingProfile, setEditingProfile] = useState(false);
    const [profileForm, setProfileForm] = useState({
        firstName: firstName,
        middleName: middleName,
        lastName: lastName,
        contactNumber: employeeContact,
        email: storedEmail,
    });
    const [validationErrors, setValidationErrors] = useState<Record<string, string>>({});
    const [profileSaving, setProfileSaving] = useState(false);

    // -- Password Gate state --------------------------------------------------
    const [passwordGate, setPasswordGate] = useState(false);
    const [gatePassword, setGatePassword] = useState('');
    const [gateError, setGateError] = useState('');
    const [gateLoading, setGateLoading] = useState(false);
    const [showGatePassword, setShowGatePassword] = useState(false);

    // -- Password change state ------------------------------------------------
    const [editingPassword, setEditingPassword] = useState(false);
    const [pwForm, setPwForm] = useState({ current: '', next: '', confirm: '' });
    const [pwError, setPwError] = useState('');
    const [pwSaving, setPwSaving] = useState(false);
    const [showCurrent, setShowCurrent] = useState(false);
    const [showNext, setShowNext] = useState(false);
    const [showConfirm, setShowConfirm] = useState(false);

    useEffect(() => {
        const t = getTabAuthItem('authToken');
        if (!t) return;
        const hasCachedProfile = Boolean(
            getTabAuthItem('firstName') &&
            getTabAuthItem('lastName') &&
            getTabAuthItem('email')
        );
        if (hasCachedProfile) return;
        api.get('/api/Auth/me')
            .then(res => res.data)
            .catch(() => null)
            .then(resJson => {
                if (!resJson || !resJson.isSuccess || !resJson.data) return;
                const data = resJson.data;
                const contact = data.contactNumber ?? data.contact ?? data.phoneNumber ?? '';
                const email = data.email ?? '';
                const firstNameVal = data.firstName ?? '';
                const middleNameVal = data.middleName ?? '';
                const lastNameVal = data.lastName ?? '';
                const suffixVal = data.suffix ?? '';

                if (firstNameVal) setTabAuthItem('firstName', firstNameVal);
                if (middleNameVal) setTabAuthItem('middleName', middleNameVal);
                if (lastNameVal) setTabAuthItem('lastName', lastNameVal);
                if (suffixVal) setTabAuthItem('suffix', suffixVal);
                if (contact) setTabAuthItem('contactNumber', contact);
                if (email) setTabAuthItem('email', email);

                setProfileForm(prev => ({
                    ...prev,
                    firstName: firstNameVal || prev.firstName,
                    middleName: middleNameVal || prev.middleName,
                    lastName: lastNameVal || prev.lastName,
                    contactNumber: contact || prev.contactNumber,
                    email: email || prev.email,
                }));
            })
            .catch(() => { });
    }, []);

    // -- "Save Changes" clicked: validate first, then open gate ---------------
    const requestSave = () => {
        if (!profileForm.firstName.trim() || !/^[A-Za-z\s]{1,50}$/.test(profileForm.firstName.trim())) {
            error('Given Name must contain letters only and be up to 50 characters.');
            return;
        }
        if (profileForm.middleName?.trim() && !/^[A-Za-z\s]{1,50}$/.test(profileForm.middleName.trim())) {
            error('Middle Name must contain letters only and be up to 50 characters.');
            return;
        }
        if (!profileForm.lastName.trim() || !/^[A-Za-z\s]{1,50}$/.test(profileForm.lastName.trim())) {
            error('Last Name must contain letters only and be up to 50 characters.');
            return;
        }
        const email = profileForm.email.trim();
        if (!email || email.length < 12 || email.length > 64 || !/^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email)) {
            error('Enter a valid Email Address (12-64 characters, local-part@domain).');
            return;
        }
        if (!profileForm.contactNumber.trim() || !/^[0-9]{11}$/.test(profileForm.contactNumber.trim())) {
            error('Contact Number must be exactly 11 digits.');
            return;
        }
        setGatePassword('');
        setGateError('');
        setShowGatePassword(false);
        setPasswordGate(true);
    };

    // -- Gate confirmed: verify password then save ----------------------------
    const handleGateConfirm = async () => {
        if (!gatePassword) { setGateError('Please enter your password.'); return; }
        setGateLoading(true);
        setGateError('');
        try {
            const verifyRes = await api.post('/api/Auth/verify-password', {
                employeeID: employeeId,
                password: gatePassword,
            });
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

    // -- Actual save (only called after password verified) --------------------
    const performSave = async () => {
        setProfileSaving(true);
        try {
            const fd = new FormData();
            fd.append('firstName', profileForm.firstName.trim());
            fd.append('middleName', profileForm.middleName.trim());
            fd.append('lastName', profileForm.lastName.trim());
            fd.append('contactNumber', profileForm.contactNumber.trim());
            fd.append('email', profileForm.email.trim());
            await api.uploadPut('/api/Profile/update-profile', fd);
            setTabAuthItem('firstName', profileForm.firstName.trim());
            setTabAuthItem('middleName', profileForm.middleName.trim());
            setTabAuthItem('lastName', profileForm.lastName.trim());
            setTabAuthItem('contactNumber', profileForm.contactNumber.trim());
            setTabAuthItem('email', profileForm.email.trim());
            setEditingProfile(false);
            success('Profile updated successfully.');
        } catch (err: any) {
            error(err.message ?? 'Something went wrong.');
        } finally {
            setProfileSaving(false);
        }
    };

    const handlePwChange = (key: keyof typeof pwForm) =>
        (e: React.ChangeEvent<HTMLInputElement>) => {
            setPwForm(prev => ({ ...prev, [key]: e.target.value }));
            setPwError('');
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

    const handleProfileChange = (key: keyof typeof profileForm) =>
        (e: React.ChangeEvent<HTMLInputElement>) => {
            const val = e.target.value;
            setProfileForm(prev => ({ ...prev, [key]: val }));
            validateField(key, val);
        };

    const handlePwSave = async () => {
        if (!pwForm.current) { setPwError('Current password is required.'); return; }
        if (pwForm.next.length < 15) { setPwError('New password must be at least 15 characters.'); return; }
        if (pwForm.next !== pwForm.confirm) { setPwError('Passwords do not match.'); return; }
        setPwSaving(true);
        try {
            await api.post('/api/Auth/change-password', { currentPassword: pwForm.current, newPassword: pwForm.next, confirmPassword: pwForm.confirm });
            success('Password changed successfully!');
            setEditingPassword(false);
            setPwForm({ current: '', next: '', confirm: '' });
        } catch (err: any) {
            setPwError(err.message ?? 'Something went wrong.');
        } finally {
            setPwSaving(false);
        }
    };

    const displayName = [profileForm.firstName, profileForm.middleName, profileForm.lastName]
        .filter(Boolean).join(' ') || 'Coordinator';
    const displayContact = profileForm.contactNumber || employeeContact;

    return (
        <div className="dashboard-content">

            {/* -- Password Gate Modal ---------------------------------------- */}
            {passwordGate && (
                <FormModal isOpen={passwordGate} onClose={() => setPasswordGate(false)}
                    title="Confirm Your Identity" subtitle="Enter your password to save your profile changes." size="sm"
                    footer={
                        <>
                            <button className="btn" onClick={() => setPasswordGate(false)} disabled={gateLoading}>Cancel</button>
                            <button className="btn btn-primary" onClick={handleGateConfirm} disabled={gateLoading || !gatePassword}>
                                {gateLoading ? <><Loader2 size={13} className="spin" /> Verifying…</> : <><Shield size={13} /> Confirm & Save</>}
                            </button>
                        </>
                    }
                >
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '8px 0 16px', gap: 8 }}>
                        <div style={{ width: 52, height: 52, borderRadius: '50%', background: 'rgba(0,169,157,0.1)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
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
            )}

            <div className="dashboard-grid" style={{ gridTemplateColumns: '1fr 1.5fr' }}>

                {/* -- Profile Card ------------------------------------------- */}
                <div className="card">
                    <div className="card-header-layout">
                        <h3>My Profile</h3>
                        {!editingProfile && (
                            <button
                                className="btn btn-primary"
                                style={{
                                    fontSize: 12.5,
                                    fontWeight: 700,
                                    padding: '8px 16px',
                                    width: 'fit-content',
                                    flexShrink: 0,
                                    marginLeft: 'auto',
                                    background: 'var(--teal, #00A99D)',
                                    color: '#ffffff',
                                    border: 'none',
                                    borderRadius: 10,
                                    boxShadow: '0 4px 12px rgba(0, 169, 157, 0.3)',
                                }}
                                onClick={() => {
                                    setEditingProfile(true);
                                    ['firstName', 'middleName', 'lastName', 'email', 'contactNumber'].forEach(k => validateField(k, (profileForm as any)[k]));
                                }}
                            >
                                <Pencil size={13} /> Edit Profile
                            </button>
                        )}
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '20px 0 16px', gap: 10 }}>
                        <div
                            className="avatar-circle large"
                            style={{
                                width: 72, height: 72, fontSize: 28,
                                background: 'linear-gradient(135deg, #4318ff, #6a5cff)',
                                boxShadow: '0 8px 20px rgba(67,24,255,0.28)',
                            }}
                        >
                            {displayName.charAt(0).toUpperCase()}
                        </div>
                        <div style={{ textAlign: 'center' }}>
                            <h4 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: 'var(--text-primary)' }}>{displayName}</h4>
                            <StatusBadge status="Active" />
                        </div>
                    </div>

                    {editingProfile ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                            <div className="field">
                                <label>First Name <span style={{ color: 'var(--status-failed)' }}>*</span></label>
                                <input
                                    type="text"
                                    value={profileForm.firstName}
                                    onChange={handleProfileChange('firstName')}
                                    placeholder="Enter first name"
                                    maxLength={50}
                                    style={validationErrors['firstName'] ? { borderColor: 'var(--status-failed)' } : {}}
                                />
                                {validationErrors['firstName'] && <span style={{ color: 'var(--status-failed)', fontSize: 11, marginTop: 4 }}>{validationErrors['firstName']}</span>}
                            </div>
                            <div className="field">
                                <label>Middle Name <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>(optional)</span></label>
                                <input
                                    type="text"
                                    value={profileForm.middleName}
                                    onChange={handleProfileChange('middleName')}
                                    placeholder="Enter middle name"
                                    maxLength={50}
                                    style={validationErrors['middleName'] ? { borderColor: 'var(--status-failed)' } : {}}
                                />
                                {validationErrors['middleName'] && <span style={{ color: 'var(--status-failed)', fontSize: 11, marginTop: 4 }}>{validationErrors['middleName']}</span>}
                            </div>
                            <div className="field">
                                <label>Last Name <span style={{ color: 'var(--status-failed)' }}>*</span></label>
                                <input
                                    type="text"
                                    value={profileForm.lastName}
                                    onChange={handleProfileChange('lastName')}
                                    placeholder="Enter last name"
                                    maxLength={50}
                                    style={validationErrors['lastName'] ? { borderColor: 'var(--status-failed)' } : {}}
                                />
                                {validationErrors['lastName'] && <span style={{ color: 'var(--status-failed)', fontSize: 11, marginTop: 4 }}>{validationErrors['lastName']}</span>}
                            </div>
                            <div className="field">
                                <label>Email Address <span style={{ color: 'var(--status-failed)' }}>*</span></label>
                                <input
                                    type="email"
                                    value={profileForm.email}
                                    onChange={handleProfileChange('email')}
                                    placeholder="e.g. name@company.com"
                                    style={validationErrors['email'] ? { borderColor: 'var(--status-failed)' } : {}}
                                />
                                {validationErrors['email'] && <span style={{ color: 'var(--status-failed)', fontSize: 11, marginTop: 4 }}>{validationErrors['email']}</span>}
                            </div>
                            <div className="field">
                                <label>Contact Number</label>
                                <input
                                    type="tel"
                                    value={profileForm.contactNumber}
                                    onChange={handleProfileChange('contactNumber')}
                                    placeholder="e.g. 09170000000"
                                    style={validationErrors['contactNumber'] ? { borderColor: 'var(--status-failed)' } : {}}
                                />
                                {validationErrors['contactNumber'] && <span style={{ color: 'var(--status-failed)', fontSize: 11, marginTop: 4 }}>{validationErrors['contactNumber']}</span>}
                            </div>
                            <div className="detail-grid" style={{ marginTop: 4 }}>
                                <div className="detail-item">
                                    <span className="detail-label">Employee ID</span>
                                    <span className="detail-value">{employeeId || '—'}</span>
                                </div>
                                <div className="detail-item">
                                    <span className="detail-label">Role</span>
                                    <span className="detail-value">Coordinator</span>
                                </div>
                            </div>
                            <div className="modal-actions" style={{ padding: '4px 0 0' }}>
                                <button
                                    className="btn"
                                    onClick={() => {
                                        setEditingProfile(false);
                                        setProfileForm({
                                            firstName: getTabAuthItem('firstName') ?? '',
                                            middleName: getTabAuthItem('middleName') ?? '',
                                            lastName: getTabAuthItem('lastName') ?? '',
                                            contactNumber: employeeContact,
                                            email: storedEmail,
                                        });
                                    }}
                                    disabled={profileSaving}
                                >
                                    Cancel
                                </button>
                                <button
                                    className="btn btn-primary"
                                    onClick={requestSave}
                                    disabled={profileSaving}
                                >
                                    {profileSaving
                                        ? <><Loader2 size={13} className="spin" /> Saving…</>
                                        : <><Save size={13} /> Save Changes</>
                                    }
                                </button>
                            </div>
                        </div>
                    ) : (
                        <div className="detail-grid" style={{ marginTop: 4 }}>
                            <div className="detail-item">
                                <span className="detail-label">
                                    <Hash size={11} style={{ display: 'inline', marginRight: 4 }} />Employee ID
                                </span>
                                <span className="detail-value">{employeeId || '—'}</span>
                            </div>
                            <div className="detail-item">
                                <span className="detail-label">
                                    <UserCircle2 size={11} style={{ display: 'inline', marginRight: 4 }} />First Name
                                </span>
                                <span className="detail-value">{profileForm.firstName || '—'}</span>
                            </div>
                            <div className="detail-item">
                                <span className="detail-label">
                                    <UserCircle2 size={11} style={{ display: 'inline', marginRight: 4 }} />Middle Name
                                </span>
                                <span className="detail-value">{profileForm.middleName || '—'}</span>
                            </div>
                            <div className="detail-item">
                                <span className="detail-label">
                                    <UserCircle2 size={11} style={{ display: 'inline', marginRight: 4 }} />Last Name
                                </span>
                                <span className="detail-value">{profileForm.lastName || '—'}</span>
                            </div>
                            <div className="detail-item">
                                <span className="detail-label">
                                    <Mail size={11} style={{ display: 'inline', marginRight: 4 }} />Email Address
                                </span>
                                <span className="detail-value">{profileForm.email || '—'}</span>
                            </div>
                            <div className="detail-item">
                                <span className="detail-label">
                                    <Shield size={11} style={{ display: 'inline', marginRight: 4 }} />Role
                                </span>
                                <span className="detail-value">Coordinator</span>
                            </div>
                            <div className="detail-item">
                                <span className="detail-label">
                                    <Phone size={11} style={{ display: 'inline', marginRight: 4 }} />Contact
                                </span>
                                <span className="detail-value">{displayContact || '—'}</span>
                            </div>
                        </div>
                    )}
                </div>

                {/* -- Right Column: Security + Account Overview -------------- */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--gap, 20px)' }}>
                    {/* -- Security Card ------------------------------------------- */}
                    <div className="card">
                        <div className="card-header-layout">
                            <h3>Security Settings</h3>
                            {!editingPassword && (
                                <button
                                    className="btn btn-primary"
                                    style={{
                                        fontSize: 12.5,
                                        fontWeight: 700,
                                        padding: '8px 16px',
                                        width: 'fit-content',
                                        flexShrink: 0,
                                        marginLeft: 'auto',
                                        background: 'var(--primary, #4318ff)',
                                        color: '#ffffff',
                                        border: 'none',
                                        borderRadius: 10,
                                        boxShadow: '0 4px 12px rgba(67, 24, 255, 0.28)',
                                    }}
                                    onClick={() => setEditingPassword(true)}
                                >
                                    <Lock size={13} /> Change Password
                                </button>
                            )}
                        </div>

                    {!editingPassword ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '4px 0' }}>
                            <div className="system-status-item" style={{ cursor: 'default' }}>
                                <div className="system-icon bg-success"><CheckCircle2 size={16} /></div>
                                <div className="system-info">
                                    <span className="system-name">Password</span>
                                    <span className="system-detail">Last updated recently</span>
                                </div>
                                <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--status-active)', background: 'rgba(5,205,153,0.12)', padding: '4px 10px', borderRadius: 999, whiteSpace: 'nowrap' }}>
                                    Secure
                                </span>
                            </div>
                            <div style={{ height: 1, background: 'var(--border)' }} />
                            <div className="system-status-item" style={{ cursor: 'default' }}>
                                <div className="system-icon bg-primary"><Shield size={16} /></div>
                                <div className="system-info">
                                    <span className="system-name">Role Permissions</span>
                                    <span className="system-detail">Operations access granted</span>
                                </div>
                                <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--primary)', background: 'rgba(67,24,255,0.1)', padding: '4px 10px', borderRadius: 999, whiteSpace: 'nowrap' }}>
                                    {displayProfileRole}
                                </span>
                            </div>
                            <div style={{ height: 1, background: 'var(--border)' }} />
                            <div className="system-status-item" style={{ cursor: 'default' }}>
                                <div className="system-icon bg-warning"><AlertCircle size={16} /></div>
                                <div className="system-info">
                                    <span className="system-name">Active Session</span>
                                    <span className="system-detail">Logged in on this device</span>
                                </div>
                                <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--status-pending)', background: 'rgba(255,181,71,0.15)', padding: '4px 10px', borderRadius: 999, whiteSpace: 'nowrap' }}>
                                    Live
                                </span>
                            </div>
                        </div>
                    ) : (
                        <div className="modal-form" style={{ padding: '4px 0 0' }}>
                            {pwError && (
                                <div className="form-api-error" style={{ marginBottom: 8 }}>
                                    <AlertCircle size={14} /><span>{pwError}</span>
                                </div>
                            )}
                            <div className="field">
                                <label>Current Password</label>
                                <div style={{ position: 'relative' }}>
                                    <input
                                        type={showCurrent ? 'text' : 'password'}
                                        value={pwForm.current}
                                        onChange={handlePwChange('current')}
                                        placeholder="Enter current password"
                                        style={{ paddingRight: 40, width: '100%' }}
                                    />
                                    <button
                                        type="button"
                                        onClick={() => setShowCurrent(p => !p)}
                                        style={{ position: 'absolute', right: 12, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-secondary)', display: 'flex', alignItems: 'center' }}
                                        tabIndex={-1}
                                    >
                                        {showCurrent ? <EyeOff size={15} /> : <Eye size={15} />}
                                    </button>
                                </div>
                            </div>
                            <div className="field">
                                <label>New Password</label>
                                <div style={{ position: 'relative' }}>
                                    <input
                                        type={showNext ? 'text' : 'password'}
                                        value={pwForm.next}
                                        onChange={handlePwChange('next')}
                                        placeholder="At least 6 characters"
                                        style={{ paddingRight: 40, width: '100%' }}
                                    />
                                    <button
                                        type="button"
                                        onClick={() => setShowNext(p => !p)}
                                        style={{ position: 'absolute', right: 12, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-secondary)', display: 'flex', alignItems: 'center' }}
                                        tabIndex={-1}
                                    >
                                        {showNext ? <EyeOff size={15} /> : <Eye size={15} />}
                                    </button>
                                </div>
                                {pwForm.next.length > 0 && (
                                    <div style={{ marginTop: 6 }}>
                                        <div style={{ display: 'flex', gap: 4 }}>
                                            {[1, 2, 3].map(level => (
                                                <div key={level} style={{
                                                    flex: 1, height: 4, borderRadius: 2,
                                                    background: pwForm.next.length >= level * 4
                                                        ? level === 1 ? 'var(--status-failed)' : level === 2 ? 'var(--status-pending)' : 'var(--status-active)'
                                                        : '#e9edf7',
                                                    transition: 'background 0.2s',
                                                }} />
                                            ))}
                                        </div>
                                        <span style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 3, display: 'block' }}>
                                            {pwForm.next.length < 4 ? 'Weak' : pwForm.next.length < 8 ? 'Fair' : 'Strong'}
                                        </span>
                                    </div>
                                )}
                            </div>
                            <div className="field">
                                <label>Confirm New Password</label>
                                <div style={{ position: 'relative' }}>
                                    <input
                                        type={showConfirm ? 'text' : 'password'}
                                        value={pwForm.confirm}
                                        onChange={handlePwChange('confirm')}
                                        placeholder="Re-enter new password"
                                        style={{ paddingRight: 40, width: '100%' }}
                                    />
                                    <button
                                        type="button"
                                        onClick={() => setShowConfirm(p => !p)}
                                        style={{ position: 'absolute', right: 12, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-secondary)', display: 'flex', alignItems: 'center' }}
                                        tabIndex={-1}
                                    >
                                        {showConfirm ? <EyeOff size={15} /> : <Eye size={15} />}
                                    </button>
                                </div>
                                {pwForm.confirm.length > 0 && pwForm.next !== pwForm.confirm && (
                                    <span style={{ fontSize: 11, color: 'var(--status-failed)', marginTop: 3, display: 'block' }}>
                                        Passwords do not match
                                    </span>
                                )}
                                {pwForm.confirm.length > 0 && pwForm.next === pwForm.confirm && (
                                    <span style={{ fontSize: 11, color: 'var(--status-active)', marginTop: 3, display: 'block' }}>
                                        ? Passwords match
                                    </span>
                                )}
                            </div>
                            <div className="modal-actions" style={{ padding: '4px 0 0' }}>
                                <button
                                    className="btn"
                                    onClick={() => {
                                        setEditingPassword(false);
                                        setPwError('');
                                        setPwForm({ current: '', next: '', confirm: '' });
                                    }}
                                    disabled={pwSaving}
                                >
                                    Cancel
                                </button>
                                <button
                                    className="btn btn-primary"
                                    onClick={handlePwSave}
                                    disabled={pwSaving}
                                >
                                    {pwSaving
                                        ? <><Loader2 size={13} className="spin" /> Saving…</>
                                        : <><Save size={13} /> Update Password</>
                                    }
                                </button>
                            </div>
                        </div>
                    )}
                    <AuthenticatorSetupCard />
                    <TrustedDevicesCard />
                    </div>

                    {/* -- Account Overview ------------------------------------------- */}
                    <div className="card">
                        <div className="card-header-layout"><h3>Account Overview</h3></div>
                        <div className="system-status-list">
                            {[
                                { icon: Users, bg: 'bg-primary', name: 'Manage Employees', detail: 'Register, edit, and deactivate accounts' },
                                { icon: Truck, bg: 'bg-warning', name: 'Delivery Oversight', detail: 'View and manage all deliveries' },
                                { icon: BarChart3, bg: 'bg-success', name: 'Analytics & Reports', detail: 'Access system-wide reports' },
                            ].map(({ icon: Icon, bg, name, detail }) => (
                                <div key={name} className="system-status-item">
                                    <div className={`system-icon ${bg}`}><Icon size={16} /></div>
                                    <div className="system-info">
                                        <span className="system-name">{name}</span>
                                        <span className="system-detail">{detail}</span>
                                    </div>
                                    <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-primary)', background: '#eef2ff', padding: '4px 10px', borderRadius: 999, whiteSpace: 'nowrap' }}>
                                        Full Access
                                    </span>
                                </div>
                            ))}
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}


// --- Modal: Reopen Approval --------------------------------------------------

interface ReopenApprovalModalProps {
    request: ReopenRequest;
    onApprove: (requestId: string, remarks: string) => void;
    onReject: (requestId: string, remarks: string) => void;
    onClose: () => void;
}

const ReopenApprovalModal: React.FC<ReopenApprovalModalProps> = ({ request, onApprove, onReject, onClose }) => {
    const [decision, setDecision] = useState<'Approve' | 'Reject' | ''>('');
    const [remarks, setRemarks] = useState('');
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [submitting, setSubmitting] = useState(false);

    const validate = (): boolean => {
        const errs: Record<string, string> = {};
        if (!decision) errs.decision = 'Please select an approval decision.';
        if (!remarks.trim()) errs.remarks = 'Admin remarks are required.';
        else if (remarks.trim().length > 500) errs.remarks = 'Remarks must not exceed 500 characters.';
        setErrors(errs);
        return Object.keys(errs).length === 0;
    };

    const handleSubmit = () => {
        if (!validate()) return;
        setSubmitting(true);
        if (decision === 'Approve') {
            onApprove(request.requestId, remarks.trim());
        } else {
            onReject(request.requestId, remarks.trim());
        }
        setSubmitting(false);
    };

    return (
        <FormModal isOpen onClose={onClose} title="Reopen Task Approval" subtitle="Review and decide on the reopening request." size="md" confirmOnCancel={true}
            footer={
                <>
                    <div style={{ flex: 1 }} />
                    <button className="btn" onClick={onClose} disabled={submitting}>Cancel</button>
                    <button className="btn btn-primary" onClick={handleSubmit} disabled={submitting || !decision}>
                        {submitting ? <><Loader2 size={13} className="spin" /> Submitting…</> : <><ThumbsUp size={13} /> Submit Decision</>}
                    </button>
                </>
            }
        >
            <div className="reopen-info-grid">
                <div className="reopen-info-item">
                    <span className="reopen-info-label">Request Ref</span>
                    <span className="reopen-info-value" style={{ fontFamily: 'monospace', fontWeight: 700 }}>{request.referenceNumber || request.requestId.slice(0, 8).toUpperCase()}</span>
                </div>
                <div className="reopen-info-item">
                    <span className="reopen-info-label">Task ID</span>
                    <span className="reopen-info-value">{request.taskId}</span>
                </div>
                <div className="reopen-info-item">
                    <span className="reopen-info-label">Task Title</span>
                    <span className="reopen-info-value">{request.taskTitle}</span>
                </div>
                <div className="reopen-info-item">
                    <span className="reopen-info-label">Employee</span>
                    <span className="reopen-info-value">{request.employeeName}</span>
                </div>
                <div className="reopen-info-item">
                    <span className="reopen-info-label">Current Status</span>
                    <StatusBadge status={request.currentStatus} size="sm" />
                </div>
                <div className="reopen-info-item">
                    <span className="reopen-info-label">Submitted</span>
                    <span className="reopen-info-value">{fmtDate(request.submittedAt)}</span>
                </div>
            </div>

            <div className="field">
                <label>Reopening Reason</label>
                <div className="reopen-reason-box">{request.reason}</div>
            </div>

            {request.supportingEvidence && (
                <div className="field">
                    <label>Supporting Evidence</label>
                    <div className="reopen-evidence-box">
                        <span style={{ fontSize: 12, color: 'var(--primary)', fontWeight: 500 }}>{request.supportingEvidence}</span>
                    </div>
                </div>
            )}

            <div className="field">
                <label>Approval Decision <span style={{ color: 'var(--status-failed)' }}>*</span></label>
                <select value={decision}
                    onChange={e => { setDecision(e.target.value as 'Approve' | 'Reject'); setErrors(prev => ({ ...prev, decision: '' })); }}
                    className={errors.decision ? 'input-error' : ''}>
                    <option value="">Select decision</option>
                    <option value="Approve">Approve</option>
                    <option value="Reject">Reject</option>
                </select>
                {errors.decision && (
                    <span style={{ fontSize: 11, color: 'var(--status-failed)', marginTop: 3, display: 'flex', alignItems: 'center', gap: 4 }}>
                        <AlertCircle size={11} />{errors.decision}
                    </span>
                )}
            </div>

            <div className="field">
                <label>Admin Remarks <span style={{ color: 'var(--status-failed)' }}>*</span></label>
                <textarea value={remarks}
                    onChange={e => { setRemarks(e.target.value); setErrors(prev => ({ ...prev, remarks: '' })); }}
                    placeholder="Provide a reason for your decision..." rows={3}
                    className={errors.remarks ? 'input-error' : ''} maxLength={500} />
                {errors.remarks && (
                    <span style={{ fontSize: 11, color: 'var(--status-failed)', marginTop: 3, display: 'flex', alignItems: 'center', gap: 4 }}>
                        <AlertCircle size={11} />{errors.remarks}
                    </span>
                )}
                <span style={{ fontSize: 11, marginTop: 3, display: 'block', textAlign: 'right', color: remarks.length > 450 ? (remarks.length >= 500 ? 'var(--status-failed)' : '#c05c00') : 'var(--text-secondary)' }}>
                    {remarks.length}/500
                </span>
            </div>
        </FormModal>
    );
};

// --- Tab: Reopen Requests -----------------------------------------------------

const ReopenTab: React.FC<{
    requests: ReopenRequest[];
    onReview: (req: ReopenRequest) => void;
}> = ({ requests, onReview }) => {
    const pending = requests.filter(r => r.status === 'Pending');
    const history = requests.filter(r => r.status !== 'Pending');
    const [pendingPage, setPendingPage] = useState(1);
    const [historyPage, setHistoryPage] = useState(1);
    const pendingTotalPages = Math.max(1, Math.ceil(pending.length / PER_PAGE));
    const historyTotalPages = Math.max(1, Math.ceil(history.length / PER_PAGE));
    const pagedPending = pending.slice((pendingPage - 1) * PER_PAGE, pendingPage * PER_PAGE);
    const pagedHistory = history.slice((historyPage - 1) * PER_PAGE, historyPage * PER_PAGE);

    return (
        <div className="dashboard-content">
            {/* Stat cards */}
            <div className="stats-row stats-row-4">
                {[
                    { label: 'PENDING REQUESTS', value: pending.length, icon: <RotateCcw size={20} strokeWidth={2.3} />, variant: 'warning', subtext: 'Awaiting review' },
                    { label: 'APPROVED', value: history.filter(r => r.status === 'Approved').length, icon: <ThumbsUp size={20} strokeWidth={2.3} />, variant: 'success', subtext: 'Task reopened' },
                    { label: 'REJECTED', value: history.filter(r => r.status === 'Rejected').length, icon: <ThumbsDown size={20} strokeWidth={2.3} />, variant: 'danger', subtext: 'Declined requests' },
                    { label: 'TOTAL', value: requests.length, icon: <ClipboardList size={20} strokeWidth={2.3} />, variant: 'teal', subtext: 'All time' },
                ].map(s => (
                    <StatusCard key={s.label} icon={s.icon} variant={s.variant} label={s.label} value={s.value} subtext={s.subtext} />
                ))}
            </div>

            {/* Pending Requests */}
            <div className="reopen-section">
                <div className="reopen-section-header">
                    <h3>Pending Reopen Requests</h3>
                    {pending.length > 0 && <span className="badge badge-amber">{pending.length} pending</span>}
                </div>
                <DataTable
                    headers={['REQUEST ID', 'TASK', 'EMPLOYEE', 'REASON', 'SUBMITTED', 'ACTIONS']}
                    loading={false}
                    emptyMessage="No pending reopen requests."
                    emptyIcon={<RotateCcw size={24} />}
                    totalRecords={pending.length}
                    currentPage={pendingPage} totalPages={pendingTotalPages} onPageChange={setPendingPage}
                >
                    {pagedPending.map(r => (
                        <tr key={r.requestId}>
                            <td style={{ fontFamily: 'monospace', fontSize: 11, color: 'var(--text-secondary)', fontWeight: 600 }}>{r.referenceNumber || r.requestId.slice(0, 8).toUpperCase()}</td>
                            <td><div style={{ fontWeight: 600, fontSize: 13 }}>{r.taskTitle}</div></td>
                            <td style={{ fontSize: 13 }}>{r.employeeName}</td>
                            <td style={{ maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 13 }}>{r.reason}</td>
                            <td style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{fmtDate(r.submittedAt)}</td>
                            <td>
                                <button className="btn btn-primary" onClick={() => onReview(r)} style={{ fontSize: 11, padding: '4px 12px' }}>
                                    <Eye size={12} /> Review
                                </button>
                            </td>
                        </tr>
                    ))}
                </DataTable>
            </div>

            {/* History */}
            {history.length > 0 && (
                <div style={{ marginTop: 24 }}>
                    <h3 style={{ marginBottom: 12, fontSize: 15 }}>Request History</h3>
                    <DataTable
                        headers={['REQUEST ID', 'TASK', 'EMPLOYEE', 'DECISION', 'REMARKS', 'REVIEWED']}
                        loading={false}
                        totalRecords={history.length}
                        currentPage={historyPage} totalPages={historyTotalPages} onPageChange={setHistoryPage}
                    >
                        {pagedHistory.map(r => (
                            <tr key={r.requestId}>
                                <td style={{ fontFamily: 'monospace', fontSize: 11, color: 'var(--text-secondary)', fontWeight: 600 }}>{r.referenceNumber || r.requestId.slice(0, 8).toUpperCase()}</td>
                                <td><div style={{ fontWeight: 600, fontSize: 13 }}>{r.taskTitle}</div></td>
                                <td style={{ fontSize: 13 }}>{r.employeeName}</td>
                                <td><StatusBadge status={r.status} size="sm" /></td>
                                <td style={{ maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 13 }}>{r.adminRemarks || '—'}</td>
                                <td style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{r.reviewedAt ? fmtDate(r.reviewedAt) : '—'}</td>
                            </tr>
                        ))}
                    </DataTable>
                </div>
            )}
        </div>
    );
};

// --- Duplicate Warning Modal --------------------------------------------------

export interface DuplicateWarningModalProps {
    duplicates: DuplicateWarningDTO[];
    details: DuplicateDetailDTO[];
    newTaskTitle?: string;
    newTaskDescription?: string;
    onViewTask: (taskId: string) => void;
    onContinue: () => void;
    onCancel: () => void;
}

const similarityColor = (p: number): string =>
    p >= 90 ? 'var(--status-failed)' : p >= 80 ? '#c05c00' : p >= 70 ? '#9a6e00' : 'var(--text-primary)';

const fmtDeadline = (d?: string | null): string => {
    if (!d) return '—';
    const dt = new Date(d);
    if (isNaN(dt.getTime())) return '—';
    return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
};

const snippet = (s?: string): string => {
    if (!s) return '';
    return s.length > 120 ? s.slice(0, 120) + '…' : s;
};

export const DuplicateWarningModal: React.FC<DuplicateWarningModalProps> = ({
    duplicates, details, newTaskTitle, newTaskDescription, onViewTask, onContinue, onCancel,
}) => (
    <FormModal isOpen onClose={onCancel}
        title="Potential duplicate task detected."
        subtitle={`The system found ${duplicates.length} similar task${duplicates.length !== 1 ? 's' : ''} in existing records. Review the matches below.`}
        size="lg"
        footer={
            <div className="modal-actions" style={{ width: '100%', justifyContent: 'flex-end' }}>
                <button className="btn btn-secondary" onClick={onCancel}><X size={13} /> Cancel</button>
                <button className="btn btn-warning" onClick={onContinue}><CheckCircle2 size={13} /> Continue Anyway</button>
            </div>
        }
    >
        {newTaskTitle && (
            <div style={{ margin: '4px 0 12px', padding: '10px 12px', background: 'rgba(2, 132, 199, 0.06)', border: '1px solid rgba(2, 132, 199, 0.25)', borderRadius: 8, fontSize: 13 }}>
                <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>New task: {newTaskTitle}</div>
                {newTaskDescription && (
                    <div style={{ color: 'var(--text-secondary)', marginTop: 2 }}>{snippet(newTaskDescription)}</div>
                )}
                <div style={{ marginTop: 6, fontSize: 11, color: '#0284c7', display: 'flex', alignItems: 'center', gap: 4 }}>
                    <Info size={12} /> Auto-numbering rule: If a task with this exact title exists, an increment number (e.g. &quot;1&quot;, &quot;2&quot;) will be added automatically.
                </div>
            </div>
        )}
        <div style={{ overflowX: 'auto', margin: '8px 0 4px' }}>
            <table className="table-card-data-table" style={{ width: '100%', fontSize: 13 }}>
                <thead>
                    <tr style={{ borderBottom: '2px solid var(--border)', textAlign: 'left' }}>
                        <th style={{ padding: '8px 8px', fontWeight: 700, width: 130 }}>Similarity</th>
                        <th style={{ padding: '8px 8px', fontWeight: 700 }}>Existing Task</th>
                        <th style={{ padding: '8px 8px', fontWeight: 700 }}>Status</th>
                        <th style={{ padding: '8px 8px', fontWeight: 700 }}>Priority</th>
                        <th style={{ padding: '8px 8px', fontWeight: 700 }}>Deadline</th>
                        <th style={{ padding: '8px 8px', fontWeight: 700 }}>Assignee</th>
                        <th style={{ padding: '8px 8px', fontWeight: 700 }}>Description</th>
                        <th style={{ padding: '8px 8px' }}></th>
                    </tr>
                </thead>
                <tbody>
                    {details.map((d, i) => (
                        <tr key={d.taskId || i} style={{ borderBottom: '1px solid var(--border)', verticalAlign: 'top' }}>
                            <td style={{ padding: '10px 8px', minWidth: 120 }}>
                                <div style={{ fontWeight: 700, color: similarityColor(d.similarityPercentage) }}>{d.similarityPercentage}%</div>
                                <div style={{ width: '100%', height: 6, background: 'var(--border)', borderRadius: 3, marginTop: 4 }}>
                                    <div style={{ width: `${Math.min(100, d.similarityPercentage)}%`, height: '100%', background: similarityColor(d.similarityPercentage), borderRadius: 3 }} />
                                </div>
                            </td>
                            <td style={{ padding: '10px 8px' }}>
                                <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{d.title}</div>
                                <div style={{ fontSize: 11, color: 'var(--text-secondary)', fontFamily: 'monospace' }}>{d.referenceNumber || (d.taskId.length > 8 ? d.taskId.slice(0, 8) + '…' : d.taskId)}</div>
                            </td>
                            <td style={{ padding: '10px 8px' }}>
                                <StatusBadge status={d.status} size="sm" />
                            </td>
                            <td style={{ padding: '10px 8px', color: 'var(--text-primary)' }}>{d.loading ? '…' : (d.priority || '—')}</td>
                            <td style={{ padding: '10px 8px', color: 'var(--text-primary)', whiteSpace: 'nowrap' }}>{d.loading ? '…' : formatDeadlineWithRemaining(d.deadline)}</td>
                            <td style={{ padding: '10px 8px', color: 'var(--text-primary)' }}>{d.loading ? '…' : (d.assignee || '—')}</td>
                            <td style={{ padding: '10px 8px', color: 'var(--text-secondary)', maxWidth: 260 }}>
                                {d.loading ? <span style={{ fontSize: 11, fontStyle: 'italic' }}>Loading…</span> : (snippet(d.description) || '—')}
                            </td>
                            <td style={{ padding: '10px 8px' }}>
                                <button className="btn" style={{ padding: '4px 10px', fontSize: 12 }} onClick={() => onViewTask(d.taskId)}><Eye size={13} /> View</button>
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    </FormModal>
);

// --- Pre-Delivery Helper ------------------------------------------------------

export const buildPreDeliveryTaskInitialData = (order: DmsPendingOrder) => {
    let dmsDeadline = '';
    let isHistoricalDeadline = false;
    let originalExpectedDelivery = '';

    if (order.expectedDelivery || (order as any).expectedDeliveryDate) {
        try {
            const raw = (order as any).expectedDeliveryDate || order.expectedDelivery;
            const parsed = parseLocalDate(raw);
            if (parsed && !isNaN(parsed.getTime())) {
                const pad = (n: number) => String(n).padStart(2, '0');
                const isMidnightOrDateOnly = typeof raw === 'string' && (
                    !raw.includes('T') ||
                    /^(\d{4})-(\d{2})-(\d{2})(?:[T\s]00:00(?::00(?:\.000)?)?(?:Z|[+-]00:?00)?)?$/.test(raw.trim())
                );
                if (isMidnightOrDateOnly) {
                    originalExpectedDelivery = `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}T00:00`;
                } else {
                    originalExpectedDelivery = `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}T${pad(parsed.getHours())}:${pad(parsed.getMinutes())}`;
                }
                const now = new Date();
                if (parsed.getTime() <= now.getTime()) {
                    isHistoricalDeadline = true;
                    const adjusted = getAdjustedSlaDeadline(order.priority || 'Medium', now);
                    dmsDeadline = formatDateForInput(adjusted);
                } else {
                    dmsDeadline = originalExpectedDelivery;
                }
            }
        } catch { }
    }
    return {
        taskTitle: `[Pre-Delivery] Delivery to ${order.recipientName} - Waybill ${order.waybillNo}`,
        taskDescription: `Pre-delivery operational validation for DMS Waybill ${order.waybillNo}.\nRecipient: ${order.recipientName} (${order.recipientContact})\nAddress: ${order.recipientAddress}, ${order.area}\nPackage: ${order.packageDescription}\nSpecial Instructions: ${order.specialInstructions || 'N/A'}${isHistoricalDeadline ? `\n\n[Note: Original DMS expected delivery (${originalExpectedDelivery}) was in the past and has been automatically adjusted to a valid future SLA deadline.]` : ''}`,
        taskCategory: 'Delivery Operations',
        priority: (['Urgent', 'High', 'Medium', 'Low'].includes(order.priority) ? order.priority : 'Medium') as Priority,
        dueAt: dmsDeadline,
        isHistoricalDeadline,
        originalExpectedDelivery,
        deliveryDetails: {
            recipientName: order.recipientName,
            recipientContact: order.recipientContact,
            deliveryAddress: order.recipientAddress,
            area: order.area,
            packageDescription: order.packageDescription,
            senderAddress: order.senderAddress || 'STARS Operations Office',
            specialInstructions: order.specialInstructions || '',
            courierEmployeeId: /^unassigned$/i.test((order.driverEmployeeId || '').trim()) ? '' : (order.driverEmployeeId || ''),
            courierFullName: /^unassigned$/i.test(((order as any).driverName || (order as any).courierFullName || '').trim()) ? '' : ((order as any).driverName || (order as any).courierFullName || ''),
            dmsOrderId: order.orderId,
            dmsWaybillNo: order.waybillNo,
            dmsStatus: order.status,
            taskType: order.taskType,
            packageType: order.packageType,
            weight: order.weight,
            itemCount: order.itemCount,
            isHistoricalDeadline,
            originalExpectedDelivery,
        }
    };
};

// --- Root Component -----------------------------------------------------------

export default function OpsAdminDashboard() {
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    usePreventBackNav();

    const employeeId = getTabAuthItem('employeeId') ?? '';
    const firstName = getTabAuthItem('firstName') ?? '';
    const lastName = getTabAuthItem('lastName') ?? '';
    const middleName = getTabAuthItem('middleName') ?? '';
    const rawRole = getTabAuthItem('userRole') || getTabAuthItem('role') || '';
    const displayRole = rawRole === 'Manager' ? 'Manager' : 'Coordinator';
    const employeeName = [firstName, middleName, lastName].filter(Boolean).join(' ') || displayRole;
    const { success, error } = useToast();
    const [confirmModal, setConfirmModal] = useState<ConfirmModalState>(CONFIRM_CLOSED);


    const [activeTab, setActiveTab] = useState<NavTab>('dashboard');
    // Close any open task detail/edit/review panels when navigating via the
    // sidebar so they don't linger over a different page.
    const handleNavChange = useCallback((tab: NavTab) => {
        setActiveTab(tab);
        setEditingTask(null);
        setViewingTask(null);
        setDetailTask(null);
        setTaskReturnTab(null);
        setOverrideTask(null);
        setReviewTask(null);
        setViewingDuplicateTask(null);
        setReviewingRequest(null);
    }, []);
    const [taskSubTab, setTaskSubTab] = useState<'list' | 'summary' | 'create' | 'templates'>('list');
    const [taskCreationIntegration, setTaskCreationIntegration] = useState<TaskCreationIntegrationContext | null>(null);
    const [settingsSubTab, setSettingsSubTab] = useState<'notification_settings' | 'evaluation_templates'>('notification_settings');
    const SIDEBAR_NAV_GROUPS = React.useMemo(() => [
        {
            label: null,
            items: [
                {
                    label: 'Task Allocation and Review System',
                    icon: 'ti ti-clipboard-list',
                    subItems: [
                        { label: 'Dashboard', onClick: () => handleNavChange('dashboard'), active: activeTab === 'dashboard' },
                        { label: 'Task Management', onClick: () => { setTaskSubTab('list'); handleNavChange('tasks'); }, active: activeTab === 'tasks' },
                        { label: 'Team Management', onClick: () => handleNavChange('team'), active: activeTab === 'team' },
                        { label: 'Organizational Structure', onClick: () => handleNavChange('org_structure'), active: activeTab === 'org_structure' },
                        { label: 'Reports', onClick: () => handleNavChange('reports'), active: activeTab === 'reports' },
                        { label: 'Performance Reviews', onClick: () => handleNavChange('performance_reviews'), active: activeTab === 'performance_reviews' },
                        { label: 'Activity Logs', onClick: () => handleNavChange('activity_logs'), active: activeTab === 'activity_logs' },
                        { label: 'Announcements', onClick: () => handleNavChange('announcements'), active: activeTab === 'announcements' },
                        { label: 'Notifications', onClick: () => handleNavChange('notifications'), active: activeTab === 'notifications' },
                    ],
                },
                {
                    label: 'Delivery Management System',
                    icon: 'ti ti-truck-delivery',
                    subItems: [
                        { label: 'Delivery Tracking', onClick: () => handleNavChange('delivery'), active: activeTab === 'delivery' },
                        { label: 'Pre-Delivery Validation', onClick: () => handleNavChange('pre_delivery'), active: activeTab === 'pre_delivery' },
                    ],
                },
                {
                    label: 'Financial Management System',
                    icon: 'ti ti-currency-dollar',
                    subItems: [
                        { label: 'Client Financial Status', onClick: () => handleNavChange('finance'), active: activeTab === 'finance' },
                    ],
                },
                {
                    label: 'General',
                    icon: 'ti ti-settings',
                    subItems: [
                        { label: 'Profile', onClick: () => handleNavChange('profile'), active: activeTab === 'profile' },
                        { label: 'Sessions', onClick: () => handleNavChange('sessions'), active: activeTab === 'sessions' },
                        { label: 'Settings', onClick: () => handleNavChange('settings'), active: activeTab === 'settings' || activeTab === 'notification_settings' || activeTab === 'evaluation_templates' },
                    ],
                },
            ],
        },
    ], [activeTab, handleNavChange]);
    const [tasks, setTasks] = useState<Task[]>([]);
    const CLASSIFICATION_MAP: Record<any, string> = {
        0: 'routine',
        1: 'special',
        '0': 'routine',
        '1': 'special',
        'Routine': 'routine',
        'SpecialTask': 'special',
        'Special': 'special'
    };
    const tmTasks = useMemo(() => {
        let createdEndorsements: Set<string>;
        try {
            createdEndorsements = new Set(JSON.parse(localStorage.getItem('stars_created_endorsements') || '[]'));
        } catch {
            createdEndorsements = new Set();
        }

        return tasks.filter(t => {
            const title = t.taskTitle || '';
            const isEndorsement = title.includes('[FOMS Endorsement]') || title.includes('[Invoice Endorsement]') || (t.taskCategory === 'Financial Operations' && title.includes('Invoice'));
            if (isEndorsement) {
                const isCompletedOrInProgress = t.taskStatus === 'Completed' || t.taskStatus === 'Done' || t.taskStatus === 'In Progress' || t.taskStatus === 'InProgress' || t.taskStatus === 'Pending Admin Review';
                const wasCreatedExplicitly = createdEndorsements.has(t.taskId) || createdEndorsements.has(t.taskNumber) || Array.from(createdEndorsements).some(id => title.includes(id));
                if (!isCompletedOrInProgress && !wasCreatedExplicitly) {
                    return false;
                }
            }
            return true;
        }).map(t => ({
        id: t.taskId,
        name: t.taskTitle,
        taskNumber: t.taskNumber || t.taskReferenceNumber,
        referenceNumber: t.taskNumber || t.taskReferenceNumber,
        classification: CLASSIFICATION_MAP[t.classification] ?? CLASSIFICATION_MAP[(t as any).Classification] ?? (String(t.classification).toLowerCase().includes('special') ? 'special' : (t.taskTitle?.startsWith('Delivery Follow-up - ') ? 'special' : '')),
        project: t.taskCategory,
        assignee: t.assignedTo ? { id: t.assignedTo, name: t.assignedEmployee || 'Unassigned' } : (t.assignees && t.assignees.length > 0 ? { id: (t.assignees[0] as any).userId || (t.assignees[0] as any).id, name: t.assignees[0].fullName || 'Unassigned' } : undefined),
        assignees: t.assignees?.map((a: any) => ({ id: a.userId ?? a.id ?? '', name: a.fullName ?? a.name ?? '' })) || (t.assignedTo ? [{ id: t.assignedTo, name: t.assignedEmployee || 'Unassigned' }] : undefined),
        priority: t.priority as TMTask['priority'],
        status: ({
            Draft: 'Backlog', Assigned: 'To do', Pending: 'To do', NotStarted: 'To do',
            'In Progress': 'In progress', InProgress: 'In progress',
            'Pending Admin Review': 'In review', DonePendingReview: 'In review',
            Done: 'Done', Completed: 'Done',
            'On Hold': 'On hold', OnHold: 'On hold',
            Cancelled: 'Cancelled', Canceled: 'Cancelled', Overdue: 'In progress'
        } as Record<string, TMTask['status']>)[t.taskStatus] || (t.taskStatus === 'Cancelled' ? 'Cancelled' : 'Backlog'),
        dueDate: t.dueAt || undefined,
        progress: (t.assignees && t.assignees.length > 0 && t.assignees[0].completionPercentage !== undefined)
            ? Math.round(t.assignees.reduce((acc, a) => acc + (a.completionPercentage || 0), 0) / t.assignees.length)
            : (t.taskStatus === 'Completed' || t.taskStatus === 'Done' ? 100 : t.taskStatus === 'In Progress' ? 50 : t.taskStatus === 'Pending Admin Review' ? 80 : t.taskStatus === 'Assigned' || t.taskStatus === 'Pending' ? 10 : 0),
        isArchived: false,
        isDeleted: t.deleted || t.Deleted || t.taskStatus === 'Cancelled' || false,
        isConfidential: t.isConfidential ?? false,
    }));
    }, [tasks]);
    const [teamMembers, setTeamMembers] = useState<TeamMember[]>([]);
    const [loadingTasks, setLoadingTasks] = useState(true);
    const [searchQuery, setSearchQuery] = useState('');
    const [userPresenceStatus, setUserPresenceStatus] = useState('Offline');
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

    const [showNew, setShowNew] = useState(false);
    const [isSavingTask, setIsSavingTask] = useState(false);
    const [createdTaskSuccess, setCreatedTaskSuccess] = useState<any | null>(null);
    const [initialTaskData, setInitialTaskData] = useState<any>(null);
    const [preDeliveryRefreshTrigger, setPreDeliveryRefreshTrigger] = useState(0);
    const [trackerTargetTaskId, setTrackerTargetTaskId] = useState<string | undefined>(undefined);
    const [trackerTargetWaybill, setTrackerTargetWaybill] = useState<string | undefined>(undefined);
    const refetchPendingOrders = useCallback(() => {
        setPreDeliveryRefreshTrigger(prev => prev + 1);
    }, []);

    const handleNavigateToCreateTaskWithIntegration = useCallback((ctx: TaskCreationIntegrationContext) => {
        setTaskCreationIntegration(ctx);
        setTaskSubTab('create');
        setShowNew(false);
        handleNavChange('tasks');
    }, [handleNavChange]);

    const handleCreateTaskFromPreDeliveryOrder = (order: DmsPendingOrder) => {
        handleNavigateToCreateTaskWithIntegration({ source: 'dms_pre_delivery', order });
    };

    const handleCreateTaskFromEndorsement = async (item: FomsEndorsementItem) => {
        let deadline = '';
        if (item.dueDate) {
            try {
                const ed = new Date(item.dueDate);
                if (!isNaN(ed.getTime())) {
                    const pad = (n: number) => String(n).padStart(2, '0');
                    deadline = `${ed.getFullYear()}-${pad(ed.getMonth() + 1)}-${pad(ed.getDate())}T${pad(ed.getHours())}:${pad(ed.getMinutes())}`;
                }
            } catch { }
        }
        const amountStr = item.invoiceAmount ? `₱${item.invoiceAmount.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '₱89,500.00';

        const testCoord = (teamMembers || []).find(tm =>
            (tm.employeeName || '').toLowerCase().includes('test coordinator') ||
            (tm as any).employeeNumber === 'CRD001' ||
            (tm.role || '').toLowerCase().includes('coordinator')
        );

        try {
            const taskPayload: any = {
                title: `[FOMS Endorsement] Invoice ${item.invoiceNumber} - ${item.clientName}`,
                description: `Deliver finalized invoice ${item.invoiceNumber} to client ${item.clientName} for official receiving endorsement and wet signature.\nAmount: ${amountStr}\n${item.billingDate ? `Billing Date: ${new Date(item.billingDate).toISOString().substring(0, 10)}\n` : ''}Due Date: ${item.dueDate ? new Date(item.dueDate).toISOString().substring(0, 10) : '30 days upon receipt'}\nAddress: ${item.clientAddress || 'Client Office Address'}\nContact: ${item.clientContactPerson || 'Client Finance Representative'}${item.clientContactNumber ? ` (${item.clientContactNumber})` : ''}\nEmail: ${item.clientEmail || 'N/A'}\nDocument: ${item.invoiceDocumentUrl || 'Attached in FOMS'}`,
                category: 'Financial Operations',
                classification: 0,
                assignmentScope: 0,
                priority: 2,
                priorityLevel: 2,
                deadline: deadline ? new Date(deadline).toISOString() : new Date(Date.now() + 30 * 86400000).toISOString(),
                assignedUserIds: testCoord?.accountId ? [testCoord.accountId] : [],
            };

            const res = await api.post('/api/Task', taskPayload);
            const created = res.data;
            const taskId = created?.data?.id ?? created?.id ?? created?.data?.Id;

            if (taskId) {
                await api.post('/api/foms-integration/tasks/link-endorsement', {
                    taskId,
                    invoiceNumber: item.invoiceNumber,
                    clientName: item.clientName,
                    invoiceAmount: item.invoiceAmount,
                }).catch(() => {});
            }

            fetchTasks().catch(() => {});
            doFetchDashboard().catch(() => {});
        } catch { }
    };
    // -- Task Management Sub-tab --
    const [editingTask, setEditingTask] = useState<Task | null>(null);
    const [viewingTask, setViewingTask] = useState<Task | null>(null);
    const [detailTask, setDetailTask] = useState<TaskViewTask | null>(null);
    const [taskReturnTab, setTaskReturnTab] = useState<NavTab | null>(null);
    const [overrideTask, setOverrideTask] = useState<Task | null>(null);
    const [reviewTask, setReviewTask] = useState<Task | null>(null);

    // -- Fetch Tasks --
    const [allTasks, setAllTasks] = useState<Task[]>([]);
    const [deletedTaskIds, setDeletedTaskIds] = useState<Set<string>>(new Set());
    const [binTasks, setBinTasks] = useState<Task[]>([]);

    // ── Awaiting Review + Overdue (derived from task status/deadlines) ──
    const [awaitingReviewNotifs, setAwaitingReviewNotifs] = useState<NotificationItem[]>([]);
    const [overdueNotifs, setOverdueNotifs] = useState<NotificationItem[]>([]);

    const fetchAwaitingReview = useCallback(async () => {
        try {
            const extractItems = (res: any): any[] => {
                const json = res?.data;
                const d = json?.data;
                return Array.isArray(json) ? json : (Array.isArray(d?.items) ? d.items : []);
            };
            const [reviewRes, overdueRes] = await Promise.allSettled([
                api.get('/api/Task', { pageNumber: 1, pageSize: 25, status: 2 }),
                api.get('/api/Task', { pageNumber: 1, pageSize: 25, isOverdue: true }),
            ]);
            const seenIds = new Set<string>();
            const rawList: any[] = [];
            for (const settled of [reviewRes, overdueRes]) {
                if (settled.status !== 'fulfilled') continue;
                for (const item of extractItems(settled.value)) {
                    const id = String(item.id ?? item.taskId ?? '');
                    if (!id || seenIds.has(id)) continue;
                    seenIds.add(id);
                    rawList.push(item);
                }
            }
            const reviewNotifs: NotificationItem[] = [];
            const overdueNotifsList: NotificationItem[] = [];
            const additions: Task[] = [];
            const PRIORITY_LABELS: Record<number, string> = { 0: 'Low', 1: 'Medium', 2: 'High', 3: 'Urgent' };
            const STATUS_LABELS: Record<number, string> = { 0: 'Assigned', 1: 'In Progress', 2: 'Pending Admin Review', 3: 'Completed', 4: 'On Hold', 5: 'Cancelled' };
            const now = new Date();
            const isCoordinator = ((getTabAuthItem('userRole') || getTabAuthItem('role')) ?? '').toLowerCase() === 'coordinator';
            const currentAccountId = getTabAuthItem('accountId') ?? getTabAuthItem('userId') ?? getTabAuthItem('employeeId') ?? '';
            const currentEmployeeName = (getTabAuthItem('employeeName') ?? `${getTabAuthItem('firstName') ?? ''} ${getTabAuthItem('lastName') ?? ''}`).trim().toLowerCase();

            rawList.forEach((t: any) => {
                const tCreatedById = t.createdById ?? t.CreatedById ?? '';
                const tCreatedByName = (t.createdByName ?? t.createdByEmployee ?? '').trim().toLowerCase();
                if (isCoordinator) {
                    const matchesId = tCreatedById && currentAccountId && tCreatedById.toLowerCase() === currentAccountId.toLowerCase();
                    const matchesName = tCreatedByName && currentEmployeeName && tCreatedByName === currentEmployeeName;
                    if (!matchesId && !matchesName && (tCreatedById || tCreatedByName)) {
                        return;
                    }
                }
                const taskId = t.id ?? t.taskId;
                const rawTitle = t.title ?? t.taskTitle ?? '';
                const title = rawTitle.length > 50 ? rawTitle.slice(0, 50) + '...' : rawTitle;
                const updatedAt = t.updatedAt ?? t.createdAt ?? new Date().toISOString();
                const createdDate = new Date(updatedAt);
                const isToday = createdDate.toDateString() === now.toDateString();
                const statusNum = t.status ?? -1;
                const deadlineStr = t.deadline ?? t.dueAt ?? null;
                const isOverdue = statusNum !== 2 && statusNum !== 3 && statusNum !== 5
                    && !!deadlineStr && new Date(deadlineStr) < now;

                if (statusNum === 2) {
                    reviewNotifs.push({
                        id: `review-${taskId}`,
                        title: 'Awaiting Your Review',
                        description: `Task '${title}' has been submitted for review.`,
                        timestamp: createdDate.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
                        date: isToday ? 'Today' : createdDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
                        createdAt: updatedAt,
                        read: false,
                        type: 'info',
                        category: 'system',
                        isToday,
                        source: 'System',
                        relatedEntityId: taskId,
                        relatedEntityType: 'task',
                    });
                } else if (isOverdue) {
                    overdueNotifsList.push({
                        id: `overdue-${taskId}`,
                        title: 'Task Overdue',
                        description: `Task '${title}' is overdue.`,
                        timestamp: createdDate.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
                        date: isToday ? 'Today' : createdDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
                        createdAt: updatedAt,
                        read: false,
                        type: 'alert',
                        category: 'system',
                        isToday,
                        source: 'System',
                        relatedEntityId: taskId,
                        relatedEntityType: 'task',
                    });
                }
                additions.push({
                    taskId,
                    taskTitle: rawTitle,
                    taskDescription: t.description ?? t.taskDescription ?? '',
                    taskCategory: t.taskCategory ?? '',
                    taskNumber: t.taskNumber ?? t.taskReferenceNumber ?? '',
                    taskReferenceNumber: t.taskNumber ?? t.taskReferenceNumber ?? '',
                    classification: (t.classification === 1 || t.classification === '1' || t.classification === 'SpecialTask' || rawTitle.startsWith('Delivery Follow-up - ')) ? 1 : (t.classification ?? t.Classification ?? 0),
                    priority: normalizeCoordinatorPriority(t.priorityLevel ?? t.priority),
                    dueAt: deadlineStr,
                    taskStatus: STATUS_LABELS[statusNum] ?? t.taskStatus ?? '',
                    taskRemarks: t.progressNotes ?? t.taskRemarks ?? '',
                    assignedEmployee: t.assignees?.length > 0 ? t.assignees[0].fullName ?? '' : '',
                    createdByEmployee: t.createdByName ?? t.createdByEmployee ?? '',
                    assignedTo: t.assignees?.length > 0 ? t.assignees[0].userId ?? '' : '',
                    createdAt: t.createdAt ?? '',
                    updatedAt: t.updatedAt ?? undefined,
                    deleted: deletedTaskIds.has(taskId),
                    supportingEvidenceUrl: t.supportingEvidenceUrl ?? '',
                    isConfidential: t.isConfidential ?? false,
                    isSLALocked: t.isSLALocked ?? false,
                    attachmentCount: t.attachmentCount ?? 0,
                });
            });
            setAwaitingReviewNotifs(reviewNotifs);
            setOverdueNotifs(overdueNotifsList);
            if (additions.length > 0) {
                setAllTasks(prev => {
                    const existing = new Set(prev.map(t => t.taskId));
                    return [...prev, ...additions.filter(a => !existing.has(a.taskId))];
                });
            }
        } catch { /* silent */ }
    }, [deletedTaskIds]);

    useEffect(() => { fetchAwaitingReview(); }, [fetchAwaitingReview]);

    const mergedHeaderNotifications = useMemo(() => {
        const realOverdueIds = new Set(
            headerNotifications
                .filter(n => n.relatedEntityId && typeof n.title === 'string' && n.title.toLowerCase().includes('is overdue'))
                .map(n => n.relatedEntityId as string)
        );
        return [...awaitingReviewNotifs, ...overdueNotifs.filter(n => !realOverdueIds.has(n.relatedEntityId as string)), ...headerNotifications];
    }, [awaitingReviewNotifs, overdueNotifs, headerNotifications]);

    // The notification page shows ONLY the server-paginated feed so every page has
    // the same number of records. Derived rows (awaiting review/overdue) are computed
    // from live task state and would inflate page 1 differently from later pages, so
    // they stay in the header dropdown (mergedHeaderNotifications) only.
    const mergedAllNotifications = useMemo(() => allNotifications, [allNotifications]);

    // Server-side pagination for task list
    const [taskPage, setTaskPage] = useState(1);
    const [taskTotalPages, setTaskTotalPages] = useState(1);
    const [taskTotalRecords, setTaskTotalRecords] = useState(0);
    const [taskPageSize, setTaskPageSize] = useState(8);
    const [taskTab, setTaskTab] = useState<'active' | 'on_hold' | 'completed' | 'bin'>('active');
    const [taskViewMode, setTaskViewMode] = useState<'table' | 'board' | 'calendar'>('table');
    const [taskFilterPrio, setTaskFilterPrio] = useState('');
    const [taskFilterStatus, setTaskFilterStatus] = useState('');
    const [taskFilterClassification, setTaskFilterClassification] = useState('');
    const [taskFilterAssignee, setTaskFilterAssignee] = useState('');
    const [taskSummary, setTaskSummary] = useState<{ active: number; inProgress: number; completed: number; overdue: number; cancelled: number; onHold: number }>({ active: 0, inProgress: 0, completed: 0, overdue: 0, cancelled: 0, onHold: 0 });

    // Reopen Requests state
    const [reopenRequests, setReopenRequests] = useState<ReopenRequest[]>([]);
    const [reopenLoading, setReopenLoading] = useState(false);
    const [reviewingRequest, setReviewingRequest] = useState<ReopenRequest | null>(null);

    // Duplicate warning state
    const [duplicateWarnings, setDuplicateWarnings] = useState<DuplicateWarningDTO[]>([]);
    const [duplicateDetails, setDuplicateDetails] = useState<DuplicateDetailDTO[]>([]);
    const [viewingDuplicateTask, setViewingDuplicateTask] = useState<TaskViewTask | null>(null);
    const [pendingTaskData, setPendingTaskData] = useState<CreateTaskDTO | null>(null);
    const [pendingFiles, setPendingFiles] = useState<File[]>([]);

    // -- Dashboard Data --
    const [dashboardData, setDashboardData] = useState<DashboardResponse | null>(null);
    const [dashboardLoading, setDashboardLoading] = useState(false);
    const [dashboardError, setDashboardError] = useState<string | null>(null);
    const [dashboardEmployees, setDashboardEmployees] = useState<EmployeeFilterOption[]>([]);
    const [dashboardDepartments, setDashboardDepartments] = useState<DepartmentFilterOption[]>([]);
    const [dashboardFilters, setDashboardFilters] = useState({ dateStart: '', dateEnd: '', employeeId: '', departmentId: '', taskStatus: '', assignmentScope: '' });

    const mountedRef = useRef(true);
    const filtersRef = useRef(dashboardFilters);
    filtersRef.current = dashboardFilters;

    const taskPageRef = useRef(taskPage);
    taskPageRef.current = taskPage;
    const taskPageSizeRef = useRef(taskPageSize);
    taskPageSizeRef.current = taskPageSize;
    const taskTabRef = useRef(taskTab);
    taskTabRef.current = taskTab;
    const taskViewModeRef = useRef(taskViewMode);
    taskViewModeRef.current = taskViewMode;
    const taskFilterPrioRef = useRef(taskFilterPrio);
    taskFilterPrioRef.current = taskFilterPrio;
    const taskFilterStatusRef = useRef(taskFilterStatus);
    taskFilterStatusRef.current = taskFilterStatus;
    const taskFilterClassificationRef = useRef(taskFilterClassification);
    taskFilterClassificationRef.current = taskFilterClassification;
    const taskFilterAssigneeRef = useRef(taskFilterAssignee);
    taskFilterAssigneeRef.current = taskFilterAssignee;
    const deletedTaskIdsRef = useRef(deletedTaskIds);
    deletedTaskIdsRef.current = deletedTaskIds;

    useEffect(() => {
        return () => { mountedRef.current = false; };
    }, []);

    const doFetchDashboard = useCallback(async () => {
        if (!mountedRef.current) return;
        if (displayRole === 'Coordinator') {
            const localMock = getLocalMockCoordinatorDashboard();
            if (localMock?.LOCAL_MOCK_COORDINATOR_DASHBOARD_DATA) {
                setDashboardData(localMock.LOCAL_MOCK_COORDINATOR_DASHBOARD_DATA);
                setDashboardError(null);
                setDashboardLoading(false);
                return;
            }
        }
        setDashboardLoading(true);
        setDashboardError(null);
        const currentFilters = filtersRef.current;

        try {
            const params = new URLSearchParams();
            const ds = currentFilters.dateStart || undefined;
            if (ds) params.append('dateRangeStart', ds);
            const de = currentFilters.dateEnd || undefined;
            if (de) params.append('dateRangeEnd', de);
            if (currentFilters.employeeId) params.append('employeeId', currentFilters.employeeId);
            if (currentFilters.departmentId) params.append('departmentId', currentFilters.departmentId);
            if (currentFilters.taskStatus) {
                const statusMap: Record<string, string> = { 'Assigned': 'NotStarted', 'In Progress': 'InProgress', 'Pending Admin Review': 'DonePendingReview', 'Completed': 'Completed', 'On Hold': 'OnHold', 'Cancelled': 'Cancelled' };
                params.append('status', statusMap[currentFilters.taskStatus] || currentFilters.taskStatus);
            }
            if (currentFilters.assignmentScope) params.append('assignmentScope', currentFilters.assignmentScope);

            const res = await axios.get(`/api/Dashboard/metrics?${params}`, { timeout: 6000 });
            if (!mountedRef.current) return;
            const body = res.data;
            if (!body.isSuccess) {
                setFallbackDashboardData();
            } else {
                setDashboardData(body.data);
                setDashboardError(null);
            }
        } catch (err: any) {
            if (!mountedRef.current) return;
            console.warn('[Dashboard] metrics unavailable, using fallback:', err?.message || err);
            setFallbackDashboardData();
        } finally {
            if (mountedRef.current) setDashboardLoading(false);
        }
    }, []);

    // Silent version for background polling — does NOT toggle dashboardLoading
    // (which would collapse the content, force the browser scroll to the top).
    const doFetchDashboardSilent = useCallback(async () => {
        if (!mountedRef.current) return;
        if (displayRole === 'Coordinator') {
            const localMock = getLocalMockCoordinatorDashboard();
            if (localMock?.LOCAL_MOCK_COORDINATOR_DASHBOARD_DATA) {
                setDashboardData(localMock.LOCAL_MOCK_COORDINATOR_DASHBOARD_DATA);
                setDashboardError(null);
                return;
            }
        }
        const currentFilters = filtersRef.current;

        try {
            const params = new URLSearchParams();
            const ds = currentFilters.dateStart || undefined;
            if (ds) params.append('dateRangeStart', ds);
            const de = currentFilters.dateEnd || undefined;
            if (de) params.append('dateRangeEnd', de);
            if (currentFilters.employeeId) params.append('employeeId', currentFilters.employeeId);
            if (currentFilters.departmentId) params.append('departmentId', currentFilters.departmentId);
            if (currentFilters.taskStatus) {
                const statusMap: Record<string, string> = { 'Assigned': 'NotStarted', 'In Progress': 'InProgress', 'Pending Admin Review': 'DonePendingReview', 'Completed': 'Completed', 'On Hold': 'OnHold', 'Cancelled': 'Cancelled' };
                params.append('status', statusMap[currentFilters.taskStatus] || currentFilters.taskStatus);
            }
            if (currentFilters.assignmentScope) params.append('assignmentScope', currentFilters.assignmentScope);

            const res = await axios.get(`/api/Dashboard/metrics?${params}`, { timeout: 6000 });
            if (!mountedRef.current) return;
            const body = res.data;
            if (body.isSuccess) {
                setDashboardData(body.data);
                setDashboardError(null);
            }
        } catch (err: any) {
            if (!mountedRef.current) return;
            console.warn('[Dashboard] silent refresh failed:', err?.message || err);
        }
    }, []);

    const setFallbackDashboardData = useCallback(() => {
        const fallback: DashboardResponse = {
            totalActiveTasks: 0,
            overdueTaskCount: 0,
            notStartedCount: 0,
            inProgressCount: 0,
            donePendingReviewCount: 0,
            onHoldCount: 0,
            completedTodayCount: 0,
            employeeWorkload: [],
            departmentWorkload: [],
            teamWorkload: [],
        };
        setDashboardData(fallback);
        setDashboardError(null);
    }, []);

    const fetchDashboardFilterOptions = useCallback(async () => {
        if (displayRole === 'Coordinator') {
            const localMock = getLocalMockCoordinatorDashboard();
            if (localMock?.LOCAL_MOCK_DASHBOARD_EMPLOYEES && localMock?.LOCAL_MOCK_DASHBOARD_DEPARTMENTS) {
                setDashboardEmployees(localMock.LOCAL_MOCK_DASHBOARD_EMPLOYEES);
                setDashboardDepartments(localMock.LOCAL_MOCK_DASHBOARD_DEPARTMENTS);
                return;
            }
        }
        try {
            const [empRes, deptRes] = await Promise.all([
                api.get('/api/Dashboard/employee-availability').catch(() => ({ data: null })),
                api.get('/api/Department').catch(() => ({ data: null })),
            ]);
            if (empRes.data) {
                const json = empRes.data;
                const list: any[] = Array.isArray(json) ? json : (Array.isArray(json.data?.items) ? json.data.items : (Array.isArray(json.data) ? json.data : []));
                setDashboardEmployees(list.map((e: any) => ({ employeeId: e.userId ?? e.UserId ?? e.employeeId, employeeName: e.fullName ?? e.FullName ?? e.employeeName })));
            }
            if (deptRes.data) {
                const json = deptRes.data;
                const depts: any[] = Array.isArray(json) ? json : (Array.isArray(json.data?.items) ? json.data.items : (Array.isArray(json.data) ? json.data : []));
                setDashboardDepartments(depts.map((d: any) => ({ departmentId: d.id ?? d.departmentId, departmentName: d.name ?? d.departmentName })));
            }
        } catch { /* non-fatal */ }
    }, []);

    const handleDashboardClearFilters = useCallback(() => {
        setDashboardFilters({ dateStart: '', dateEnd: '', employeeId: '', departmentId: '', taskStatus: '', assignmentScope: '' });
    }, []);

    // -- Activity Logs --

    // -- Activity Logs --
    const [activityLogs, setActivityLogs] = useState<any[]>([]);
    const [activityLogPage, setActivityLogPage] = useState(1);
    const [activityLogTotalPages, setActivityLogTotalPages] = useState(1);
    const [activityLogTotalRecords, setActivityLogTotalRecords] = useState(0);
    const [activityLogLoading, setActivityLogLoading] = useState(false);
    const [activityLogSearch, setActivityLogSearch] = useState('');
    const [activityLogEmployee, setActivityLogEmployee] = useState('');
    const [activityLogType, setActivityLogType] = useState('');
    const [activityLogDateFrom, setActivityLogDateFrom] = useState('');
    const [activityLogDateTo, setActivityLogDateTo] = useState('');
    const ACTIVITY_LOG_PAGE_SIZE = 15;

    const fetchActivityLogs = useCallback(async (page: number, silent = false) => {
        if (!silent) setActivityLogLoading(true);
        try {
            const isManager = rawRole === 'Manager';
            const endpoint = isManager ? '/api/audit-logs' : '/api/audit-logs/my';
            const params: any = { pageNumber: page, pageSize: ACTIVITY_LOG_PAGE_SIZE };
            if (isManager) {
                if (activityLogType) params.actionType = activityLogType;
                if (activityLogDateFrom) params.dateRangeStart = activityLogDateFrom;
                if (activityLogDateTo) params.dateRangeEnd = activityLogDateTo;
            }
            const res = await api.get(endpoint, params);
            const json = res?.data;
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
    }, [rawRole, activityLogType, activityLogDateFrom, activityLogDateTo]);

    const filteredActivityLogs = useMemo(() => {
        const isManager = rawRole === 'Manager';
        return activityLogs.filter(log => {
            if (isManager && activityLogEmployee) {
                const actorId = String(log.userId || log.actorId || '');
                const actorName = (log.actorName || log.userName || [log.firstName, log.lastName].filter(Boolean).join(' ')).toLowerCase();
                const emp = teamMembers.find(m => m.accountId === activityLogEmployee || m.employeeNumber === activityLogEmployee);
                const empName = (emp?.employeeName || '').toLowerCase();
                if (actorId !== activityLogEmployee && (!empName || !actorName.includes(empName))) {
                    return false;
                }
            }
            if (!isManager) {
                if (activityLogType && String(log.actionType || '').toLowerCase() !== activityLogType.toLowerCase()) {
                    return false;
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
            }
            if (!activityLogSearch) return true;
            const q = activityLogSearch.toLowerCase().trim();
            return (
                (log.actorName || '').toLowerCase().includes(q) ||
                (log.actorRole || '').toLowerCase().includes(q) ||
                (log.actionType || '').toLowerCase().includes(q) ||
                (log.description || '').toLowerCase().includes(q) ||
                (log.targetEntity || '').toLowerCase().includes(q) ||
                (log.ipAddress || '').toLowerCase().includes(q)
            );
        });
    }, [activityLogs, activityLogSearch, activityLogEmployee, activityLogType, activityLogDateFrom, activityLogDateTo, rawRole, teamMembers]);

    useEffect(() => {
        if (activeTab === 'activity_logs') {
            fetchActivityLogs(1);
        }
    }, [activeTab, fetchActivityLogs]);

    // -- Update fetchTasks --
    const fetchTasks = useCallback(async (silent: boolean = false) => {
        if (!silent) {
            setLoadingTasks(true);
        }
        try {
            const tabStatus = taskTabRef.current === 'on_hold' ? '4' : taskTabRef.current === 'completed' ? '3' : taskTabRef.current === 'bin' ? '5' : '';
            // The Active tab filters out Done, Cancelled, and On Hold tasks client-side in Table/Calendar view,
            // while Board view displays the Done / Completed column alongside active columns.
            const excludeStatusParam = taskTabRef.current === 'active'
                ? (taskViewModeRef.current === 'board' ? `&excludeStatuses=4,5` : `&excludeStatuses=3,4,5`)
                : ``;
            const prioParam = taskFilterPrioRef.current ? `&priority=${encodeURIComponent(taskFilterPrioRef.current)}` : ``;
            let filterStatusParam = '';
            let statusParam = tabStatus ? `&status=${tabStatus}` : '';
            if (taskFilterStatusRef.current) {
                if (taskFilterStatusRef.current.toLowerCase() === 'overdue') {
                    filterStatusParam = '&isOverdue=true';
                } else if (!tabStatus) {
                    const STATUS_NUM_MAP: Record<string, string> = {
                        'Backlog': '0', 'To do': '0', 'Assigned': '0',
                        'In progress': '1', 'In Progress': '1',
                        'In review': '2', 'Pending Admin Review': '2',
                        'Done': '3', 'Completed': '3',
                        'On hold': '4', 'On Hold': '4',
                        'Cancelled': '5'
                    };
                    statusParam = `&status=${STATUS_NUM_MAP[taskFilterStatusRef.current] ?? taskFilterStatusRef.current}`;
                }
            }
            const CLASSIFICATION_PARAM_MAP: Record<string, string> = { routine: '0', special: '1' };
            const classificationParam = taskFilterClassificationRef.current
                ? `&classification=${CLASSIFICATION_PARAM_MAP[taskFilterClassificationRef.current] ?? taskFilterClassificationRef.current}`
                : ``;
            const assigneeParam = taskFilterAssigneeRef.current ? `&assignedToUserId=${encodeURIComponent(taskFilterAssigneeRef.current)}` : ``;
            const res = await api.get(`/api/Task?pageNumber=1&pageSize=500${statusParam}${excludeStatusParam}${prioParam}${filterStatusParam}${classificationParam}${assigneeParam}`);
            const jsonRes = res.data;
            const rawList: any[] = Array.isArray(jsonRes) ? jsonRes : (Array.isArray(jsonRes?.data?.items) ? jsonRes.data.items : (Array.isArray(jsonRes?.data) ? jsonRes.data : []));

            if (jsonRes?.data?.totalCount !== undefined) {
                setTaskTotalRecords(jsonRes.data.totalCount);
                setTaskTotalPages(jsonRes.data.totalPages ?? 1);
            }

            // Summary counts come from the server (computed across ALL pages, respecting visibility)
            if (jsonRes?.data) {
                setTaskSummary({
                    active: jsonRes.data.activeCount ?? 0,
                    inProgress: jsonRes.data.inProgressCount ?? 0,
                    completed: jsonRes.data.completedCount ?? 0,
                    overdue: jsonRes.data.overdueCount ?? 0,
                    cancelled: jsonRes.data.cancelledCount ?? 0,
                    onHold: jsonRes.data.onHoldCount ?? 0,
                });
            }

            const PRIORITY_LABELS: Record<number, string> = { 0: 'Low', 1: 'Medium', 2: 'High', 3: 'Urgent' };
            const STATUS_LABELS: Record<number, string> = { 0: 'Assigned', 1: 'In Progress', 2: 'Pending Admin Review', 3: 'Completed', 4: 'On Hold', 5: 'Cancelled' };
            const normalized: Task[] = rawList.map(t => {
                let statusStr = '';
                if (typeof t.status === 'number') {
                    statusStr = STATUS_LABELS[t.status] ?? 'Assigned';
                } else if (typeof t.status === 'string') {
                    const sLower = t.status.toLowerCase();
                    if (sLower === 'cancelled' || sLower === 'canceled') statusStr = 'Cancelled';
                    else if (sLower === 'onhold' || sLower === 'on hold') statusStr = 'On Hold';
                    else if (sLower === 'completed' || sLower === 'done') statusStr = 'Completed';
                    else if (sLower === 'inprogress' || sLower === 'in progress') statusStr = 'In Progress';
                    else if (sLower === 'donependingreview' || sLower === 'pending admin review' || sLower === 'pending review') statusStr = 'Pending Admin Review';
                    else if (sLower === 'notstarted' || sLower === 'assigned' || sLower === 'to do') statusStr = 'Assigned';
                    else statusStr = t.status;
                } else {
                    statusStr = t.taskStatus || 'Assigned';
                }
                const priorityStr = normalizeCoordinatorPriority(t.priorityLevel ?? t.priority);
                const rawTitle = t.title ?? t.taskTitle ?? '';
                return {
                    taskId: t.id ?? t.taskId,
                    taskTitle: rawTitle,
                    taskDescription: t.description ?? t.taskDescription ?? '',
                    taskCategory: t.taskCategory ?? '',
                    taskNumber: t.taskNumber ?? t.taskReferenceNumber ?? '',
                    taskReferenceNumber: t.taskNumber ?? t.taskReferenceNumber ?? '',
                    classification: (t.classification === 1 || t.classification === '1' || t.classification === 'SpecialTask' || rawTitle.startsWith('Delivery Follow-up - ')) ? 1 : (t.classification ?? t.Classification ?? 0),
                    priority: priorityStr as Priority,
                    dueAt: t.deadline ?? t.dueAt ?? null,
                    taskStatus: statusStr,
                    taskRemarks: t.progressNotes ?? t.taskRemarks ?? '',
                    assignedEmployee: t.assignees?.length > 0 ? t.assignees[0].fullName ?? '' : '',
                    createdById: t.createdById ?? t.CreatedById ?? '',
                    createdByEmployee: t.createdByName ?? t.createdByEmployee ?? '',
                    assignedTo: t.assignees?.length > 0 ? t.assignees[0].userId ?? '' : '',
                    assignees: (t.assignees ?? []).map((a: any) => ({
                        userId: a.userId ?? a.id ?? '',
                        fullName: a.fullName ?? a.FullName ?? '',
                        completionPercentage: a.completionPercentage ?? a.CompletionPercentage ?? 0,
                    })),
                    createdAt: t.createdAt ?? '',
                    updatedAt: t.updatedAt ?? undefined,
                    deleted: deletedTaskIdsRef.current.has(t.id ?? t.taskId) || statusStr === 'Cancelled',
                    supportingEvidenceUrl: t.supportingEvidenceUrl ?? '',
                    isConfidential: t.isConfidential ?? false,
                    isSLALocked: t.isSLALocked ?? false,
                    attachmentCount: t.attachmentCount ?? 0,
                    assignmentScope: t.assignmentScope ?? t.AssignmentScope ?? 0,
                };
            });

            const isCoordinator = ((getTabAuthItem('userRole') || getTabAuthItem('role')) ?? '').toLowerCase() === 'coordinator';
            const currentAccountId = (getTabAuthItem('accountId') ?? getTabAuthItem('userId') ?? '').toLowerCase();
            const currentEmployeeNum = (getTabAuthItem('employeeId') ?? '').toLowerCase();
            const currentEmployeeName = (getTabAuthItem('employeeName') ?? `${getTabAuthItem('firstName') ?? ''} ${getTabAuthItem('lastName') ?? ''}`).trim().toLowerCase();

            const scopedTasks = isCoordinator
                ? normalized.filter(t => {
                    // If coordinator identity is not stored, preserve server-scoped tasks
                    if (!currentAccountId && !currentEmployeeNum && !currentEmployeeName) return true;

                    const cId = (t.createdById ?? '').toLowerCase();
                    const cEmp = (t.createdByEmployee ?? '').trim().toLowerCase();
                    const aTo = (t.assignedTo ?? '').toLowerCase();
                    const aEmp = (t.assignedEmployee ?? '').trim().toLowerCase();

                    // Creator match
                    if (currentAccountId && cId === currentAccountId) return true;
                    if (currentEmployeeNum && cId === currentEmployeeNum) return true;
                    if (currentEmployeeName && cEmp && (cEmp === currentEmployeeName || currentEmployeeName.includes(cEmp) || cEmp.includes(currentEmployeeName))) return true;

                    // Flexible name match (e.g., middle name differences)
                    if (currentEmployeeName && cEmp) {
                        const nameParts = currentEmployeeName.split(' ').filter(Boolean);
                        const cEmpParts = cEmp.split(' ').filter(Boolean);
                        if (nameParts.length >= 2 && cEmpParts.length >= 2) {
                            if (nameParts[0] === cEmpParts[0] && nameParts[nameParts.length - 1] === cEmpParts[cEmpParts.length - 1]) {
                                return true;
                            }
                        }
                    }

                    // Assignee match (handling task)
                    if (currentAccountId && aTo === currentAccountId) return true;
                    if (currentEmployeeNum && aTo === currentEmployeeNum) return true;
                    if (currentEmployeeName && aEmp && (aEmp === currentEmployeeName || currentEmployeeName.includes(aEmp) || aEmp.includes(currentEmployeeName))) return true;
                    if (t.assignees && t.assignees.some((a: any) => {
                        const uid = (a.userId ?? a.id ?? '').toLowerCase();
                        const uname = (a.fullName ?? a.name ?? '').trim().toLowerCase();
                        return (currentAccountId && uid === currentAccountId) ||
                               (currentEmployeeNum && uid === currentEmployeeNum) ||
                               (currentEmployeeName && uname && (uname === currentEmployeeName || currentEmployeeName.includes(uname) || uname.includes(currentEmployeeName)));
                    })) {
                        return true;
                    }

                    // If task has no creator id/name attached, retain it because server GetAllAsync already filtered by user token
                    if (!cId && !cEmp) return true;

                    return false;
                })
                : normalized;

            setAllTasks(scopedTasks);
            const isBinTab = taskTabRef.current === 'bin';
            setTasks(isBinTab ? scopedTasks : scopedTasks.filter(t => !t.deleted));
        } catch {
            if (!silent) console.warn('[fetchTasks] Failed to load tasks');
        } finally {
            if (!silent) setLoadingTasks(false);
        }
    }, []);

    const fetchBinRecords = async () => {
        try {
            const res = await api.get(`/api/Task/bin-records/${employeeId}`);
            const data = res.data;

            setBinTasks(data);
        } catch {
            setBinTasks([]);
        }
    };

    // -- Restore task --
    const handleRestoreTask = async (taskId: string) => {
        try {
            await api.patch(`/api/Task/${taskId}/restore`);
            setDeletedTaskIds(prev => {
                const next = new Set(prev);
                next.delete(taskId);
                return next;
            });
            setAllTasks(prev => prev.map(t =>
                t.taskId === taskId ? { ...t, deleted: false } : t
            ));
            setTasks(prev => {
                const restored = allTasks.find(t => t.taskId === taskId);
                return restored ? [...prev, { ...restored, deleted: false }] : prev;
            });
            success('Task restored successfully.');
            await fetchTasks();
            await doFetchDashboard();
            await fetchBinRecords();
        } catch (err: any) {
            error(err.message ?? 'Failed to restore task.');
        }
    };

    const handleEmptyBin = () => {
        setConfirmModal({
            isOpen: true,
            variant: 'danger',
            title: 'Empty Trash Bin',
            description: 'Permanently remove all items in the bin? This action cannot be undone.',
            confirmLabel: 'Empty Bin',
            onConfirm: async () => {
                setConfirmModal(CONFIRM_CLOSED);
                try {
                    await api.delete('/api/Task/empty-bin');

                    setBinTasks([]);
                    await fetchTasks();
                    success('Bin emptied successfully.');
                } catch (err: any) {
                    error(err.message ?? 'Failed to empty bin.');
                }
            }
        });
    };

    // -- Fetch Team Members (for assignee dropdown) --
    const fetchTeamMembers = async () => {
        try {
            const res = await api.get('/api/Task/assignable-users?pageNumber=1&pageSize=100');
            const body = res.data;
            const rawList: any[] = Array.isArray(body) ? body : (Array.isArray(body?.data?.items) ? body.data.items : (Array.isArray(body?.data?.data) ? body.data.data : (Array.isArray(body?.data) ? body.data : [])));

            setTeamMembers(rawList.map(e => ({
                accountId: e.userId ?? e.UserId ?? e.id,
                employeeName: (e.fullName ?? e.FullName ?? e.employeeName ?? e.EmployeeName ?? '').trim(),
                employeeNumber: (e.employeeNumber ?? e.EmployeeNumber ?? e.employeeId ?? e.EmployeeId ?? '').trim(),
                role: e.role ?? '',
                presenceStatus: e.availabilityStatus ?? e.AvailabilityStatus ?? 'Active',
                departmentId: e.departmentId ? String(e.departmentId) : (e.DepartmentId ? String(e.DepartmentId) : undefined),
                department: e.department ?? e.Department ?? e.departmentName ?? e.DepartmentName ?? '',
            })));
        } catch {
            setTeamMembers([]);
        }
    };

    const fetchReopenRequests = async () => {
        setReopenLoading(true);
        try {
            const res = await api.get('/api/Task/reopen-requests');
            const data: any[] = res.data;
            setReopenRequests(data.map((r: any) => ({
                requestId: r.requestId,
                referenceNumber: r.referenceNumber,
                taskId: r.taskId,
                taskTitle: r.taskTitle,
                employeeName: r.employeeName,
                employeeId: r.employeeId,
                reason: r.reason,
                supportingEvidence: r.supportingEvidence,
                currentStatus: r.currentStatus,
                status: r.status,
                submittedAt: r.submittedAt,
                reviewedAt: r.reviewedAt,
                adminRemarks: r.adminRemarks,
            })));
        } catch {
            setReopenRequests([]);
        } finally {
            setReopenLoading(false);
        }
    };

    useEffect(() => {
        fetchTasks();
        fetchBinRecords();
        fetchTeamMembers();
        fetchReopenRequests();
        fetchDashboardFilterOptions();
        const t = getTabAuthItem('authToken');
        if (!t) return;
        api.get('/api/Auth/me')
            .then(res => res.data)
            .catch(() => null)
            .then(resJson => {
                if (!resJson || !resJson.isSuccess || !resJson.data) return;
                const data = resJson.data;
                if (data.id) {
                    setTabAuthItem('userId', String(data.id));
                    setTabAuthItem('accountId', String(data.id));
                }
                const contact = data.contactNumber ?? data.contact ?? data.phoneNumber ?? '';
                const email = data.email ?? '';
                const firstNameVal = data.firstName ?? '';
                const middleNameVal = data.middleName ?? '';
                const lastNameVal = data.lastName ?? '';
                const suffixVal = data.suffix ?? '';

                if (firstNameVal) setTabAuthItem('firstName', firstNameVal);
                if (middleNameVal) setTabAuthItem('middleName', middleNameVal);
                if (lastNameVal) setTabAuthItem('lastName', lastNameVal);
                if (suffixVal) setTabAuthItem('suffix', suffixVal);
                if (contact) setTabAuthItem('contactNumber', contact);
                if (email) setTabAuthItem('email', email);

                const fullName = [firstNameVal, middleNameVal, lastNameVal, suffixVal].map(s => (s ?? '').trim()).filter(Boolean).join(' ');
                if (fullName) setTabAuthItem('employeeName', fullName);
            })
            .catch(() => { });
    }, []);

    // -- Create Task --
    const handleNewTask = async (data: CreateTaskDTO, skipDuplicateCheck = false) => {
        setIsSavingTask(true);
        try {
            // Step 5: Safety check on deadline for pre-delivery tasks before POST /api/Task
            const isDelivery = !!(data as any).deliveryDetails;
            if (isDelivery && data.deadline) {
                const dDate = new Date(data.deadline);
                const now = new Date();
                if (dDate.getTime() <= now.getTime()) {
                    const prioStr = ['Low', 'Medium', 'High', 'Urgent'][data.priorityLevel] || 'Medium';
                    const adjusted = getAdjustedSlaDeadline(prioStr, now);
                    data.deadline = adjusted.toISOString();
                }
            }

            // Check for duplicates before saving (requirement 1, 7)
            if (!skipDuplicateCheck) {
                try {
                    const checkRes = await api.post('/api/Duplicate/check', { title: data.title, description: data.description });
                    const checkJson = checkRes.data;
                    if (checkJson?.isSuccess && checkJson?.data?.hasDuplicates && checkJson.data.matches?.length > 0) {
                        setDuplicateWarnings(checkJson.data.matches);
                        setPendingTaskData(data);
                        fetchDuplicateDetails(checkJson.data.matches);
                        setIsSavingTask(false);
                        return;
                    }
                } catch {
                    // Duplicate check failed — proceed with creation
                }
            }

            const res = await api.post('/api/Task', data);
            const created = res.data;
            const taskId = created?.data?.id ?? created?.id ?? created?.data?.Id;
            const createdTitle = created?.data?.title ?? created?.title ?? created?.data?.Title ?? data.title;

            // Save delivery details if enabled and provided
            if (taskId && (data as any).deliveryDetails) {
                try {
                    await api.put(`/api/dms-integration/tasks/${taskId}/delivery-details`, (data as any).deliveryDetails);
                } catch {
                    try {
                        await api.put(`/api/dms-integration/tasks/${taskId}/delivery-details`, (data as any).deliveryDetails);
                    } catch (delErr) {
                        console.error('Failed to attach DMS delivery details to task after retry:', delErr);
                        toastError('Task created, but failed to attach DMS delivery details. Please sync manually.');
                    }
                }
                const delObj = (data as any).deliveryDetails;
                if (delObj?.dmsOrderId || delObj?.dmsWaybillNo) {
                    recordCreatedDmsOrder(delObj.dmsOrderId, delObj.dmsWaybillNo);
                    window.dispatchEvent(new CustomEvent('stars:dms-task-created', {
                        detail: { orderId: delObj.dmsOrderId, waybillNo: delObj.dmsWaybillNo, taskId }
                    }));
                }
            }

            // Link FOMS invoice endorsement if task was created from endorsement
            if (taskId && (data.title || '').includes('[FOMS Endorsement]')) {
                try {
                    const invMatch = (data.title || '').match(/\[FOMS Endorsement\]\s+Invoice\s+([A-Za-z0-9-]+)/i) || (data.title || '').match(/Invoice\s+([A-Za-z0-9-]+)/i);
                    const invoiceNumber = invMatch ? invMatch[1] : '';
                    const titleParts = (data.title || '').split(/\s+-\s+/);
                    const parsedClient = titleParts.length > 1 ? titleParts.slice(1).join(' - ').trim() : undefined;
                    if (invoiceNumber) {
                        await api.post('/api/foms-integration/tasks/link-endorsement', {
                            taskId,
                            invoiceNumber,
                            clientName: parsedClient,
                        });
                    }
                } catch (linkErr) {
                    console.error('Failed to link FOMS endorsement to task:', linkErr);
                }
            }

            // Upload supporting documents if provided
            if (taskId && pendingFiles.length > 0) {
                const results = await Promise.allSettled(pendingFiles.map(async (file) => {
                    const fileFormData = new FormData();
                    fileFormData.append('file', file);
                    await api.upload(`/api/tasks/${taskId}/attachments`, fileFormData);
                }));
                const failed = results.filter(r => r.status === 'rejected').length;
                const uploaded = results.length - failed;
                setPendingFiles([]);
                if (failed > 0) {
                    error(`${uploaded} attachment(s) uploaded, ${failed} failed.`);
                }
            }

            const assigneeId = data.assignedUserIds?.[0] || (data as any).assignedTo;
            const assigneeObj = teamMembers.find(m => m.accountId === assigneeId || (m as any).id === assigneeId || (m as any).employeeId === assigneeId);
            const priorityStr = normalizeCoordinatorPriority(data.priorityLevel ?? (data as any).priority);

            setCreatedTaskSuccess({
                taskId,
                taskNumber: created?.data?.taskNumber ?? created?.taskNumber ?? created?.data?.TaskNumber,
                title: createdTitle,
                priority: priorityStr,
                assigneeName: assigneeObj?.employeeName || (assigneeId ? 'Assigned Employee' : 'Team / Department'),
                isDelivery: !!(data as any).deliveryDetails,
                waybillNo: (data as any).deliveryDetails?.dmsWaybillNo,
                recipientName: (data as any).deliveryDetails?.recipientName,
                area: (data as any).deliveryDetails?.area,
            });

            setShowNew(false);
            setInitialTaskData(null);
            setPendingTaskData(null);
            fetchTasks().catch(() => { });
            doFetchDashboard().catch(() => { });
            refetchPendingOrders();
        } catch (err: any) {
            const status = err.response?.status;
            const respData = err.response?.data;
            const serverMsg = respData?.message || respData?.Message || respData?.title || '';
            const detail = respData?.errors ? Object.values(respData.errors).flat().join('. ') : '';
            const rawText = typeof respData === 'string' ? respData : JSON.stringify(respData || '');
            console.error('[handleNewTask] status:', status, 'response:', rawText);
            const fallback = status === 500 ? 'Server error - check console for details.' : 'Failed to create task.';
            error(serverMsg || detail || fallback);
        } finally {
            setIsSavingTask(false);
        }
    };

    // -- Record duplicate-warning decision (continue/cancel) --
    const recordDuplicateDecision = async (decision: 'continue' | 'cancel') => {
        if (!pendingTaskData) return;
        try {
            await api.post('/api/Duplicate/decision', {
                title: pendingTaskData.title,
                description: pendingTaskData.description,
                decision,
                matchCount: duplicateWarnings.length,
                topSimilarity: duplicateWarnings[0]?.similarityPercentage ?? null,
                matchedTaskIds: duplicateWarnings.map(d => d.taskId),
            });
        } catch {
            // decision recording must never block the flow
        }
    };

    // -- Enrich duplicate matches with per-task detail (parallel fetch) --
    const fetchDuplicateDetails = async (matches: DuplicateWarningDTO[]) => {
        if (!matches.length) return;
        setDuplicateDetails(matches.map(m => ({ ...m, loading: true })));
        const PRIORITY_LABELS: Record<number, string> = { 0: 'Low', 1: 'Medium', 2: 'High', 3: 'Urgent' };
        const results = await Promise.allSettled(
            matches.map(m => api.get(`/api/Task/${m.taskId}`).then(res => res?.data?.data ?? res?.data))
        );
        setDuplicateDetails(matches.map((m, i) => {
            const r = results[i];
            if (r.status !== 'fulfilled' || !r.value) {
                return { ...m, loading: false, error: true };
            }
            const dto: any = r.value;
            return {
                ...m,
                referenceNumber: dto.taskNumber ?? dto.taskReferenceNumber ?? dto.referenceNumber ?? '',
                description: dto.description ?? '',
                deadline: dto.deadline ?? null,
                priority: normalizeCoordinatorPriority(dto.priorityLevel ?? dto.priority),
                assignee: dto.assignees?.length > 0 ? (dto.assignees[0].fullName ?? '') : '',
                loading: false,
                error: false,
            };
        }));
    };

    // -- Map /api/Task/{id} response into a TaskViewTask --
    const mapTaskDetailToTaskView = (dto: any): TaskViewTask => {
        const STATUS_LABELS: Record<number, TaskViewTask['taskStatus']> = {
            0: 'Not Started', 1: 'In Progress', 2: 'Done/Pending Review',
            3: 'Completed', 4: 'On Hold', 5: 'Cancelled',
        };
        const PRIORITY_LABELS: Record<number, TaskViewTask['priority']> = {
            0: 'Low', 1: 'Medium', 2: 'High', 3: 'Urgent',
        };
        const rawStatus = dto.status;
        let taskStatus: TaskViewTask['taskStatus'];
        if (typeof rawStatus === 'number') {
            taskStatus = STATUS_LABELS[rawStatus] ?? 'Not Started';
        } else {
            const s: string = (rawStatus ?? '') as string;
            if (s === 'Pending Admin Review' || s === 'DonePendingReview') taskStatus = 'Done/Pending Review';
            else if (s === 'NotStarted') taskStatus = 'Not Started';
            else if (s === 'InProgress') taskStatus = 'In Progress';
            else if (s === 'OnHold') taskStatus = 'On Hold';
            else if (s === 'Completed') taskStatus = 'Completed';
            else if (s === 'Cancelled') taskStatus = 'Cancelled';
            else taskStatus = (s as TaskViewTask['taskStatus']) || 'Not Started';
        }
        return {
            taskId: dto.id ?? '',
            taskTitle: dto.title ?? '',
            taskDescription: dto.description ?? '',
            priority: normalizeCoordinatorPriority(dto.priorityLevel ?? dto.priority),
            dueAt: dto.deadline ?? null,
            taskStatus,
            cancellationReason: dto.cancellationReason ?? dto.CancellationReason ?? undefined,
            taskRemarks: dto.progressNotes ?? '',
            assignedEmployee: dto.assignees?.length > 0 ? (dto.assignees[0].fullName ?? '') : '',
            createdByEmployee: dto.createdByName ?? '',
            assignedTo: dto.assignees?.length > 0 ? (dto.assignees[0].userId ?? '') : '',
            assignees: (dto.assignees ?? []).map((a: any) => ({
                fullName: a.fullName ?? a.FullName ?? '',
                completionPercentage: a.completionPercentage ?? a.CompletionPercentage ?? 0,
            })),
            createdAt: dto.createdAt ?? '',
            isConfidential: dto.isConfidential ?? false,
            isSLALocked: dto.isSLALocked ?? false,
            attachmentCount: dto.attachmentCount ?? 0,
            assignedDepartmentId: dto.assignedDepartmentId ?? undefined,
            assignedDepartmentName: dto.assignedDepartmentName ?? undefined,
            assignmentScope: dto.assignmentScope ?? dto.AssignmentScope ?? 0,
            taskNumber: dto.taskNumber ?? dto.taskReferenceNumber ?? '',
            taskReferenceNumber: dto.taskNumber ?? dto.taskReferenceNumber ?? dto.referenceNumber ?? '',
        };
    };

    // -- Open a matched task in the full TaskView --
    const openDuplicateTask = async (taskId: string) => {
        try {
            const res = await api.get(`/api/Task/${taskId}`);
            const dto = res?.data?.data ?? res?.data;
            if (dto) {
                setActiveTab('tasks');
                setDetailTask(mapTaskDetailToTaskView(dto));
                setViewingDuplicateTask(null);
                setShowNew(false);
                setDuplicateWarnings([]);
                setDuplicateDetails([]);
                setPendingTaskData(null);
            }
        } catch {
            error('Failed to load task details.');
        }
    };

    // -- Open a task in coordinator TaskView by ID with RBAC Enforcement --
    const handleOpenTaskById = useCallback(async (taskId: string) => {
        if (!taskId || taskId === '00000000-0000-0000-0000-000000000000') return;
        const found = tasks.find(t => t.taskId === taskId) || allTasks.find(t => t.taskId === taskId);
        if (found) {
            setActiveTab('tasks');
            setTaskSubTab('list');
            setDetailTask(found as any);
        }
        try {
            const res = await api.get(`/api/Task/${taskId}`);
            const data = res.data?.data ?? res.data;
            if (data) {
                setActiveTab('tasks');
                setTaskSubTab('list');
                setDetailTask(mapTaskDetailToTaskView(data));
            } else if (!found) {
                error('Task not found.');
            }
        } catch (err: any) {
            if (found) return;
            const status = err?.response?.status;
            if (status === 403 || status === 401) {
                const message = err?.response?.data?.message || 'Access Denied: You do not have permission to view this task.';
                error(message);
            } else if (status === 404) {
                error('Task not found.');
            } else {
                error(err?.response?.data?.message || err?.message || 'Failed to load task details.');
            }
        }
    }, [tasks, allTasks, error]);

    const openCoordinatorTaskById = handleOpenTaskById;

    // -- URL Deep-Linking: open task if ?taskId=... query param is present on mount --
    useEffect(() => {
        const taskIdParam = searchParams.get('taskId');
        if (taskIdParam) {
            handleOpenTaskById(taskIdParam);
        }
    }, [searchParams, handleOpenTaskById]);

    // -- Update Task --
    const handleEditTask = async (taskId: string, data: UpdateTaskDTO) => {
        try {
            await api.put(`/api/Task/${taskId}`, data);

            if (pendingFiles.length > 0) {
                const results = await Promise.allSettled(pendingFiles.map(async (file) => {
                    const fileFormData = new FormData();
                    fileFormData.append('file', file);
                    await api.upload(`/api/tasks/${taskId}/attachments`, fileFormData);
                }));
                const failed = results.filter(r => r.status === 'rejected').length;
                const uploaded = results.length - failed;
                setPendingFiles([]);
                if (failed > 0) {
                    error(`Task updated. ${uploaded} attachment(s) uploaded, ${failed} failed.`);
                } else {
                    success(`Task updated. ${uploaded} attachment(s) uploaded.`);
                }
            } else {
                success('Task updated successfully.');
            }

            await fetchTasks();
            await doFetchDashboard();
            setEditingTask(null);
        } catch (err: any) {
            console.error('Update task error:', err);
            error(err.message || err.Message || 'Failed to update task.');
        }
    };

    // -- Delete a task attachment --
    const handleDeleteAttachment = async (attachmentId: string) => {
        try {
            await api.delete(`/api/attachments/${attachmentId}`);
            success('Attachment deleted.');
            setDetailTask(prev => prev ? { ...prev, attachmentCount: Math.max(0, (prev.attachmentCount ?? 0) - 1) } : prev);
            setViewingDuplicateTask(prev => prev ? { ...prev, attachmentCount: Math.max(0, (prev.attachmentCount ?? 0) - 1) } : prev);
            fetchTasks();
        } catch (err: any) {
            error(err.response?.data?.message || err.response?.data?.Message || 'Failed to delete attachment.');
            throw err;
        }
    };

    // -- Reopen Task (direct admin override) --
    const handleReopenTask = async (taskId: string) => {
        try {
            const formData = new FormData();
            formData.append('Reason', 'Admin reopen request');
            await api.upload(`/api/Task/${taskId}/reopen-request`, formData);
            await fetchTasks();
            await doFetchDashboard();
            await fetchReopenRequests();
            success('Reopen request submitted for review.');
        } catch (err: any) {
            error(err.message ?? 'Failed to reopen task.');
        }
    };

    // -- FSM Status Transition --
    const STATUS_TO_BACKEND: Record<string, string> = {
        'Not Started': 'NotStarted', 'In Progress': 'InProgress', 'Pending Admin Review': 'DonePendingReview',
        'Done/Pending Review': 'DonePendingReview', 'Completed': 'Completed', 'On Hold': 'OnHold', 'Cancelled': 'Cancelled',
    };
    const updatingTaskIdsRef = useRef<Set<string>>(new Set());
    const handleStatusTransition = async (taskId: string, newStatus: TaskStatus) => {
        if (updatingTaskIdsRef.current.has(taskId)) return;
        const task = tasks.find(t => t.taskId === taskId);
        if (!task) { error('Task not found.'); return; }
        updatingTaskIdsRef.current.add(taskId);
        const previousTasks = tasks;
        setTasks(ts => ts.map(t => t.taskId === taskId ? { ...t, status: newStatus } : t));
        try {
            await api.patch(`/api/Task/${taskId}/status`, { newStatus: STATUS_TO_BACKEND[newStatus] || newStatus });
            if (newStatus === 'Completed') {
                if (taskViewModeRef.current !== 'board') {
                    setTaskTab('completed');
                }
                syncDmsTaskCompleted(taskId).catch(() => {});
                window.dispatchEvent(new CustomEvent('stars:dms-task-updated', { detail: { taskId } }));
            }
            setViewingTask(null);
            success('Task status updated successfully.');
            await Promise.all([fetchTasks(true), doFetchDashboard()]);
        } catch (err: any) {
            setTasks(previousTasks);
            error(err.response?.data?.message ?? err.message ?? 'Invalid task status transition.');
        } finally {
            updatingTaskIdsRef.current.delete(taskId);
        }
    };

    // -- Task Review (Approve & Close / Return for Rework) --
    const handleReviewTask = async (taskId: string, adminDecision: 'Approve & Close' | 'Return for Rework', reviewerRemarks: string) => {
        try {
            await api.patch(`/api/Task/${taskId}/review`, {
                isApproved: adminDecision === 'Approve & Close',
                remarks: reviewerRemarks || undefined,
            });
            if (adminDecision === 'Approve & Close') {
                setTaskTab('completed');
                syncDmsTaskCompleted(taskId).catch(() => {});
                const rTask = tasks.find(t => t.taskId === taskId) || allTasks.find(t => t.taskId === taskId);
                if (rTask && ((rTask.taskTitle || '').includes('[FOMS Endorsement]') || (rTask as any).title?.includes('[FOMS Endorsement]'))) {
                    api.post(`/api/foms-integration/tasks/${taskId}/resend`, {}).catch(() => {});
                }
                window.dispatchEvent(new CustomEvent('stars:dms-task-updated', { detail: { taskId } }));
            }
            await fetchTasks();
            await fetchAwaitingReview();
            await doFetchDashboard();

            let waybillMsg = '';
            if (adminDecision === 'Approve & Close') {
                try {
                    const delRes = await api.get(`/api/dms-integration/tasks/${taskId}/delivery-details`);
                    const waybill = delRes?.data?.data?.dmsWaybillNo;
                    if (waybill) {
                        waybillMsg = ` DMS Delivery Order created (Waybill: ${waybill}).`;
                    }
                } catch { /* ignore */ }
            }

            success(
                adminDecision === 'Approve & Close'
                    ? `Task officially closed and recorded.${waybillMsg}`
                    : 'Task returned for rework. The employee has been notified.'
            );
        } catch (err: any) {
            error(err.message ?? 'Failed to submit review decision.');
        }
    };

    // -- Admin Override (completed task) --
    const handleAdminOverride = async (taskId: string, reason: string, remarks: string, requestedStatus: string) => {
        try {
            await api.post(`/api/Task/${taskId}/override`, {
                OverrideReason: reason,
                AdminRemarks: remarks,
                ApprovalConfirmation: true,
                RequestedStatus: requestedStatus,
            });
            await fetchTasks();
            setOverrideTask(null);
            success('Administrator override applied — Task reopened — Audit Log entry generated.');
        } catch (err: any) {
            error(err.message ?? 'Administrator override failed.');
        }
    };

    // -- Approve Reopen Request --
    const handleApproveReopen = async (requestId: string, adminRemarks: string) => {
        try {
            await api.patch(`/api/Task/reopen-requests/${requestId}/review`, {
                ApprovalDecision: 'Approve',
                AdminRemarks: adminRemarks,
            });
            setReopenRequests(prev => prev.map(r =>
                r.requestId === requestId
                    ? { ...r, status: 'Approved', adminRemarks, reviewedAt: new Date().toISOString() }
                    : r
            ));
            await fetchTasks();
            await doFetchDashboard();
            setReviewingRequest(null);
            success('Reopening request approved — Task reopened — Task history preserved — Audit Log entry generated.');
        } catch (err: any) {
            error(err.message ?? 'Failed to approve reopen request.');
        }
    };

    // -- Reject Reopen Request --
    const handleRejectReopen = async (requestId: string, adminRemarks: string) => {
        try {
            await api.patch(`/api/Task/reopen-requests/${requestId}/review`, {
                ApprovalDecision: 'Reject',
                AdminRemarks: adminRemarks,
            });
            setReopenRequests(prev => prev.map(r =>
                r.requestId === requestId
                    ? { ...r, status: 'Rejected', adminRemarks, reviewedAt: new Date().toISOString() }
                    : r
            ));
            await doFetchDashboard();
            setReviewingRequest(null);
            success('Reopening request rejected — Original task preserved — Audit Log entry generated.');
        } catch (err: any) {
            error(err.message ?? 'Failed to reject reopen request.');
        }
    };

    const handleDeleteTask = (taskId: string) => {
        setConfirmModal({
            isOpen: true,
            variant: 'danger',
            title: 'Delete Task',
            description: 'Delete this task? This cannot be undone.',
            confirmLabel: 'Delete',
            cancelLabel: 'Keep',
            onConfirm: async () => {
                setConfirmModal(CONFIRM_CLOSED);
                try {
                    await api.delete(`/api/Task/${taskId}`);

                    // Track locally so refetches don't resurrect the task
                    setDeletedTaskIds(prev => new Set(prev).add(taskId));
                    setAllTasks(prev => prev.map(t =>
                        t.taskId === taskId ? { ...t, deleted: true } : t
                    ));
                    setTasks(prev => prev.filter(t => t.taskId !== taskId));
                    setEditingTask(null);
                    setViewingTask(null);
                    setDetailTask(null);
                    success('Task deleted successfully.');

                    await fetchTasks();
                    await doFetchDashboard();
                    await fetchBinRecords();

                } catch (err: any) {
                    error(err.message ?? 'Something went wrong.');
                }
            }
        });
    };

    const handleLogout = async () => {
        await performLogout();
    };

    const pageTitles: Record<NavTab, string> = {
        dashboard: 'Board Overview',
        tasks: 'Task Management',
        team: 'Team Management',
        org_structure: 'Organizational Structure',
        delivery: 'Delivery Tracking',
        pre_delivery: 'Pre-Delivery Validation',
        finance: 'Client Financial Status',
        reports: 'Performance Reports',
        profile: 'My Profile',
        reopen: 'Reopen Requests',
        templates: 'Task Templates',
        approvals: 'Approvals',
        activity_logs: 'Activity Logs',
        announcements: 'Announcements',
        notifications: 'Notifications',
        sessions: 'Sessions',
        notification_settings: 'Notification Settings',
        evaluation_templates: 'Evaluation Templates',
        performance_reviews: 'Performance Reviews',
        settings: 'Settings',
    };

    // -- Fetch dashboard data on mount and when filters change --
    useEffect(() => {
        doFetchDashboard();
    }, [dashboardFilters]);

    useEffect(() => {
        fetchActivityLogs(1);
    }, []);

    // Re-fetch activity logs whenever the Activity Logs tab becomes active
    useEffect(() => {
        if (activeTab === 'activity_logs') {
            fetchActivityLogs(1);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeTab]);

    // Poll activity logs while the Activity Logs tab is open so new entries
    // appear without reloading the page
    useEffect(() => {
        if (activeTab !== 'activity_logs') return;
        const interval = setInterval(() => {
            fetchActivityLogs(activityLogPage);
        }, 15000);
        return () => clearInterval(interval);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeTab, activityLogPage]);

    // -- Polling: keep notifications fresh on every tab --
    useEffect(() => {
        const interval = setInterval(() => {
            fetchHeaderNotifications();
            fetchAwaitingReview();
        }, 30000);
        return () => clearInterval(interval);
    }, []);

    // -- Silent auto-refresh of the task list while the Tasks tab is open --
    useEffect(() => {
        if (activeTab !== 'tasks') return;
        fetchTasks(true);
        const interval = setInterval(() => {
            fetchTasks(true);
        }, 30000);
        return () => clearInterval(interval);
    }, [activeTab]);

    // Re-fetch tasks when page, page size, tab, view mode, or a dropdown filter changes
    useEffect(() => { fetchTasks(tasks.length > 0); }, [taskPage, taskPageSize, taskTab, taskViewMode, taskFilterPrio, taskFilterStatus, taskFilterClassification, taskFilterAssignee]);

    // -- Auto-refresh dashboard data every 30 seconds (silent, no loading state) --
    useEffect(() => {
        const interval = setInterval(() => {
            // Silent refresh: skip the loading spinner so the page doesn't collapse
            // and force-scroll to the top. Only update data.
            doFetchDashboardSilent();
        }, 30000);
        return () => clearInterval(interval);
    }, []);

    return (
        <div className="dashboard-container">
            <Sidebar
                logoUrl={SpeedexLogo}
                logoText="SPEEDEX"
                navGroups={SIDEBAR_NAV_GROUPS}
                profile={{
                    name: employeeName || displayRole,
                    role: displayRole,
                    avatarInitials: getInitials(employeeName || displayRole),
                }}
                onProfileClick={() => handleNavChange('profile')}
                onLogout={handleLogout}
            />

            {/* -- Main -- */}
            <main className="main-viewport">
                <GlobalHeader
                    title={pageTitles[activeTab]}
                    breadcrumbs={[{ label: displayRole }, { label: pageTitles[activeTab] }]}
                    notifications={mergedHeaderNotifications}
                    profile={{
                        name: employeeName || displayRole,
                        role: displayRole,
                        avatarInitials: getInitials(employeeName || displayRole),
                    }}
                    onSettings={() => handleNavChange('profile')}
                    onLogout={handleLogout}
                    onViewAllNotifications={() => handleNavChange('notifications')}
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
                            openCoordinatorTaskById(taskId);
                            return;
                        }
                        if (n.relatedEntityType === 'announcement') {
                            handleNavChange('announcements');
                        } else {
                            handleNavChange('notifications');
                        }
                    }}
                />

                {activeTab === 'dashboard' && (
                    <>
                        <div className="dashboard-content" style={{ paddingTop: 0, paddingBottom: 0, marginBottom: 0 }}>
                            <AnnouncementBanner variant="strip" onNavigateToAnnouncements={() => handleNavChange('announcements')} />
                        </div>
                        <DashboardTab
                            dashboardData={dashboardData}
                            dashboardEmployees={dashboardEmployees}
                            dashboardDepartments={dashboardDepartments}
                            dashboardLoading={dashboardLoading}
                            dashboardError={dashboardError}
                            filters={dashboardFilters}
                            onFilterChange={setDashboardFilters}
                            onClearFilters={handleDashboardClearFilters}
                            onNewTask={() => { setTaskCreationIntegration(null); handleNavChange('tasks'); setTaskSubTab('create'); }}
                            onRefresh={() => doFetchDashboard().catch(() => { })}
                            isCoordinator={displayRole === 'Coordinator'}
                            tasks={tasks}
                            onViewTask={task => { setActiveTab('tasks'); setDetailTask(task); }}
                            onCreateTaskForEndorsement={handleCreateTaskFromEndorsement}
                            onNavigateToCreateTask={handleNavigateToCreateTaskWithIntegration}
                            onOpenTask={(taskId) => {
                                const found = tasks.find(t => t.taskId === taskId) || allTasks.find(t => t.taskId === taskId);
                                if (found) {
                                    setActiveTab('tasks');
                                    setDetailTask(found as any);
                                } else {
                                    api.get(`/api/Task/${taskId}`).then(res => {
                                        if (res.data?.data) {
                                            setActiveTab('tasks');
                                            setDetailTask(mapTaskDetailToTaskView(res.data.data));
                                        }
                                    }).catch(() => {
                                        setActiveTab('tasks');
                                    });
                                }
                            }}
                        />
                    </>
                )}

                {activeTab === 'tasks' && (
                    <>
                        {detailTask ? (
                            <div className="dashboard-content">
                                <TaskView
                                    task={detailTask}
                                    backLabel={taskReturnTab === 'reports' ? 'Return to Reports Dashboard' : undefined}
                                    breadcrumbRoot={taskReturnTab === 'reports' ? 'Reports' : undefined}
                                    onEdit={() => { setEditingTask(detailTask); setDetailTask(null); }}
                                    onReopen={() => handleReopenTask(detailTask.taskId)}
                                    onClose={() => {
                                        setDetailTask(null);
                                        if (taskReturnTab === 'reports') {
                                            setActiveTab('reports');
                                            setTaskReturnTab(null);
                                        }
                                    }}
                                    onApprove={(id) => handleReviewTask(id, 'Approve & Close', 'Approved via TaskView.')}
                                    onReject={(id, reason) => handleReviewTask(id, 'Return for Rework', reason)}
                                    onDeleteAttachment={handleDeleteAttachment}
                                    onUpdate={(updated) => {
                                        setDetailTask(updated);
                                        fetchTasks();
                                    }}
                                    onNavigateToDeliveryTracker={(taskId, waybillNo) => {
                                        setDetailTask(null);
                                        setTrackerTargetTaskId(taskId);
                                        setTrackerTargetWaybill(waybillNo);
                                        handleNavChange('delivery');
                                    }}
                                />
                            </div>
                        ) : (
                            <div className="dashboard-content" style={{ gap: 12 }}>
                                <SubTabNav
                                    className="tasks-subtab-nav"
                                    tabs={[
                                        { key: 'list', label: 'Task List' },
                                        { key: 'summary', label: 'Summary' },
                                        { key: 'create', label: 'Create Task' },
                                        { key: 'templates', label: 'Task Templates' },
                                    ]}
                                    activeTab={taskSubTab}
                                    onTabChange={key => setTaskSubTab(key as 'list' | 'summary' | 'create' | 'templates')}
                                />
                                {taskSubTab === 'list' && (
                                    <TaskManager
                                        tasks={tmTasks}
                                        summary={taskSummary}
                                        showSummaryCards={false}
                                        activeTab={taskTab}
                                        onTabChange={tab => { setTaskTab(tab); setTaskFilterStatus(''); setTaskPage(1); }}
                                        onViewModeChange={setTaskViewMode}
                                        filterPrio={taskFilterPrio}
                                        onFilterPrioChange={val => { setTaskFilterPrio(val); setTaskPage(1); }}
                                        filterStatus={taskFilterStatus}
                                        onFilterStatusChange={val => { setTaskFilterStatus(val); setTaskPage(1); }}
                                        filterClassification={taskFilterClassification}
                                        onFilterClassificationChange={val => { setTaskFilterClassification(val); setTaskPage(1); }}
                                        filterAssignee={taskFilterAssignee}
                                        onFilterAssigneeChange={val => { setTaskFilterAssignee(val); setTaskPage(1); }}
                                        teamMembers={teamMembers.map(m => ({ accountId: m.accountId, employeeName: m.employeeName }))}
                                        onNewTask={() => { setTaskCreationIntegration(null); setTaskSubTab('create'); setShowNew(false); }}
                                        onEdit={id => setEditingTask(tasks.find(t => t.taskId === id) ?? null)}
                                        onView={id => handleOpenTaskById(id)}
                                        onArchive={ids => { ids.forEach(id => handleDeleteTask(id)); }}
                                        onRestore={ids => { ids.forEach(id => handleRestoreTask(id)); }}
                                        onDelete={ids => { ids.forEach(id => handleDeleteTask(id)); }}
                                        onMarkDone={ids => { ids.forEach(id => handleStatusTransition(id, 'Completed')); }}
                                        onPushBack={(taskId, reason) => handleReviewTask(taskId, 'Return for Rework', reason)}
                                        onStatusChange={(taskId, status) => handleStatusTransition(taskId, status as any)}
                                    />
                                )}
                                {taskSubTab === 'summary' && (
                                    <TaskSummaryTab tasks={tmTasks} />
                                )}
                                {taskSubTab === 'create' && (
                                    <AIAssignmentView
                                        initialIntegration={taskCreationIntegration}
                                        onClearIntegration={() => setTaskCreationIntegration(null)}
                                        onBack={() => {
                                            setTaskCreationIntegration(null);
                                            setTaskSubTab('list');
                                        }}
                                        onTaskCreated={() => {
                                            setTaskCreationIntegration(null);
                                            setTaskSubTab('list');
                                            fetchTasks().catch(() => { });
                                            doFetchDashboard().catch(() => { });
                                        }}
                                    />
                                )}
                                {taskSubTab === 'templates' && (
                                    <TemplateTab teamMembers={teamMembers} />
                                )}
                            </div>
                        )}
                    </>
                )}
                {activeTab === 'team' && (
                    <div className="dashboard-content">
                        <TeamTab
                            embedded
                            tasks={tasks}
                            teamMembers={teamMembers}
                            onView={id => setViewingTask(tasks.find(t => t.taskId === id) ?? null)}
                        />
                    </div>
                )}
                {activeTab === 'org_structure' && (
                    <div className="dashboard-content">
                        <OrgStructureTab
                            coordinatorScope={{
                                allowedEmployeeIds: teamMembers.map(m => m.accountId).filter(Boolean),
                                allowedEmployeeNumbers: teamMembers.map(m => m.employeeNumber).filter(Boolean) as string[],
                                allowedDepartmentIds: Array.from(new Set([
                                    ...dashboardDepartments.map(d => d.departmentId).filter(Boolean),
                                    ...teamMembers.map(m => m.departmentId).filter(Boolean) as string[],
                                ])),
                            }}
                        />
                    </div>
                )}
                {activeTab === 'templates' && <TemplateTab teamMembers={teamMembers} />}
                {activeTab === 'approvals' && <ApprovalsWrapper />}
                {activeTab === 'reports' && (
                    <ReportsTab
                        tasks={tasks}
                        teamMembers={teamMembers}
                        onNavigateToTab={tab => { if (tab !== 'kpi_configuration') handleNavChange(tab); }}
                                                onViewTask={(taskId) => {
                            setTaskReturnTab('reports');
                            handleOpenTaskById(taskId);
                        }}
                    />
                )}
                {activeTab === 'profile' && <ProfileTab />}
                {activeTab === 'reopen' && (
                    <ReopenTab
                        requests={reopenRequests}
                        onReview={req => setReviewingRequest(req)}
                    />
                )}
                {activeTab === 'activity_logs' && (
                    <div className="dashboard-content">
                        <DataTable
                            title=""
                            headers={['User ID', 'Action', 'Timestamp', 'Activity Description', 'Affected Record', 'IP Address']}
                            loading={activityLogLoading}
                            searchQuery={activityLogSearch}
                            onSearchChange={val => setActivityLogSearch(val)}
                            searchPlaceholder="Search by user, action, or record…"
                            filterElements={
                                <>
                                    {rawRole === 'Manager' && (
                                        <SearchableSelect
                                            value={activityLogEmployee}
                                            onChange={val => setActivityLogEmployee(val)}
                                            placeholder="All Users"
                                            searchPlaceholder="Search users..."
                                            options={teamMembers.slice(0, 100).map(emp => ({
                                                value: emp.accountId || emp.employeeNumber,
                                                label: emp.employeeName
                                            }))}
                                            width={180}
                                        />
                                    )}
                                    <select
                                        value={activityLogType}
                                        onChange={e => { setActivityLogType(e.target.value); }}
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
                                    {(activityLogSearch || activityLogEmployee || activityLogType || activityLogDateFrom || activityLogDateTo) && (
                                        <button
                                            className="btn btn-sm"
                                            onClick={() => {
                                                setActivityLogSearch('');
                                                setActivityLogEmployee('');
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
                            emptyMessage="No audit logs found."
                            emptyIcon={<Activity size={24} />}
                            totalRecords={activityLogTotalRecords || filteredActivityLogs.length}
                            currentPage={activityLogPage}
                            totalPages={activityLogTotalPages}
                            onPageChange={p => fetchActivityLogs(p)}
                        >
                            {filteredActivityLogs.map((log: any) => {
                                const badge = getAuditBadgeStyle(log.actionType ?? '');
                                const activityDesc = getActivityDescription(log, teamMembers);
                                const empName = log.actorName || log.userName || (log.firstName ? [log.firstName, log.middleName, log.lastName].filter(Boolean).join(' ') : '');
                                const displayName = empName || 'System';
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
                                                {activityDesc}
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
                    <div className="dashboard-content">
                        <AnnouncementsTab canCreate={true} />
                    </div>
                )}

                {activeTab === 'delivery' && (
                    <div className="dashboard-content">
                        <DmsDeliveryTab
                            tasks={tasks}
                            initialTaskId={trackerTargetTaskId}
                            initialWaybill={trackerTargetWaybill}
                            onViewTask={handleOpenTaskById}
                            onClearInitialTarget={() => {
                                setTrackerTargetTaskId(undefined);
                                setTrackerTargetWaybill(undefined);
                            }}
                        />
                    </div>
                )}

                {activeTab === 'pre_delivery' && (
                    <div className="dashboard-content">
                        <PreDeliveryTab
                            tasks={tasks}
                            onCreateTaskForOrder={handleCreateTaskFromPreDeliveryOrder}
                            onViewTask={handleOpenTaskById}
                            refreshPendingTrigger={preDeliveryRefreshTrigger}
                            onRefreshPending={refetchPendingOrders}
                            onNavigateToDeliveryTracker={() => handleNavChange('delivery')}
                        />
                    </div>
                )}

                {activeTab === 'notifications' && (
                    <div className="dashboard-content">
                        <NotificationsTab
                            extraNotifications={mergedHeaderNotifications as any}
                            onViewTask={(taskId) => {
                                openCoordinatorTaskById(taskId);
                            }}
                        />
                    </div>
                )}

                {activeTab === 'sessions' && (
                    <div className="dashboard-content">
                        <SessionsTab />
                    </div>
                )}
                {activeTab === 'finance' && (
                    <div className="dashboard-content">
                        <FomsFinancialMetricsView
                            onCreateTaskForEndorsement={handleCreateTaskFromEndorsement}
                            onNavigateToCreateTask={handleNavigateToCreateTaskWithIntegration}
                            onTaskCreated={() => { fetchTasks(); }}
                            onViewClientTasks={() => {
                                handleNavChange('tasks');
                                setTaskTab('active');
                            }}
                            onOpenTask={(taskId) => {
                                const found = tasks.find(t => t.taskId === taskId) || allTasks.find(t => t.taskId === taskId);
                                if (found) {
                                    setActiveTab('tasks');
                                    setDetailTask(found as any);
                                } else {
                                    api.get(`/api/Task/${taskId}`).then(res => {
                                        if (res.data?.data) {
                                            setActiveTab('tasks');
                                            setDetailTask(mapTaskDetailToTaskView(res.data.data));
                                        }
                                    }).catch(() => {
                                        setActiveTab('tasks');
                                    });
                                }
                            }}
                        />
                    </div>
                )}
                {(activeTab === 'settings' || activeTab === 'notification_settings' || activeTab === 'evaluation_templates') && (
                    <div className="dashboard-content" style={{ padding: '16px 20px' }}>
                        <div style={{ width: '100%', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
                            <SubTabNav
                                tabs={[
                                    { key: 'notification_settings', label: 'Notification Settings', icon: <Clock size={14} /> },
                                    { key: 'evaluation_templates', label: 'Evaluation Templates', icon: <Sliders size={14} /> },
                                ]}
                                activeTab={
                                    activeTab === 'notification_settings' || activeTab === 'evaluation_templates'
                                        ? activeTab
                                        : settingsSubTab
                                }
                                onTabChange={key => {
                                    const next = key as 'notification_settings' | 'evaluation_templates';
                                    setSettingsSubTab(next);
                                    handleNavChange('settings');
                                }}
                            />
                            {(activeTab === 'notification_settings' || (activeTab === 'settings' && settingsSubTab === 'notification_settings')) && (
                                <NotificationSettingsTab />
                            )}
                            {(activeTab === 'evaluation_templates' || (activeTab === 'settings' && settingsSubTab === 'evaluation_templates')) && (
                                <EvaluationTemplateTab departments={dashboardDepartments.map(d => ({ id: d.departmentId, name: d.departmentName }))} />
                            )}
                        </div>
                    </div>
                )}
                {activeTab === 'performance_reviews' && (
                    <div className="dashboard-content" style={{ padding: '24px 32px' }}>
                        <div style={{ width: '100%', margin: '0 auto' }}>
                            <PerformanceReviewTab
                                departments={dashboardDepartments.map(d => ({ id: d.departmentId, name: d.departmentName }))}
                                onNavigateToTab={handleNavChange}
                            />
                        </div>
                    </div>
                )}
            </main>

            {/* -- Modals -- */}
            {showNew && (
                <TaskModal
                    key="new-task"
                    mode="new"
                    initial={initialTaskData || {}}
                    teamMembers={teamMembers}
                    tasks={tasks}
                    onSave={data => handleNewTask(data as CreateTaskDTO)}
                    onClose={() => { setShowNew(false); setInitialTaskData(null); setDuplicateWarnings([]); setDuplicateDetails([]); setViewingDuplicateTask(null); setPendingTaskData(null); setPendingFiles([]); }}
                    showSuccess={success}
                    onFileChange={f => setPendingFiles(f)}
                    hideOverlay={duplicateWarnings.length > 0 && !!pendingTaskData && !viewingDuplicateTask}
                    isSaving={isSavingTask}
                />
            )}
            {editingTask && (
                <TaskModal
                    key={`edit-${editingTask.taskId}`}
                    mode="edit"
                    initial={editingTask}
                    teamMembers={teamMembers}
                    tasks={tasks}
                    onSave={data => handleEditTask(editingTask.taskId, data as UpdateTaskDTO)}
                    onClose={() => setEditingTask(null)}
                    onDelete={() => handleDeleteTask(editingTask.taskId)}
                    onFileChange={f => setPendingFiles(f)}
                />
            )}
            {viewingTask && (
                <ViewModal
                    task={viewingTask}
                    onEdit={() => { setEditingTask(viewingTask); setViewingTask(null); }}
                    onReopen={() => handleReopenTask(viewingTask.taskId)}
                    onStatusChange={(id, status) => handleStatusTransition(id, status)}
                    onAdminOverride={(id) => setOverrideTask(tasks.find(t => t.taskId === id) ?? null)}
                    onClose={() => setViewingTask(null)}
                    onViewMore={() => { setActiveTab('tasks'); setDetailTask(viewingTask); setViewingTask(null); }}
                    onReview={() => { setReviewTask(viewingTask); setViewingTask(null); }}
                />
            )}

            {overrideTask && (
                <AdminOverrideModal
                    task={overrideTask}
                    onSubmit={(reason, remarks, requestedStatus) => handleAdminOverride(overrideTask.taskId, reason, remarks, requestedStatus)}
                    onClose={() => setOverrideTask(null)}
                />
            )}
            {reviewTask && (
                <TaskReviewModal
                    task={reviewTask}
                    onSubmit={(taskId, decision, remarks) => handleReviewTask(taskId, decision, remarks)}
                    onClose={() => setReviewTask(null)}
                />
            )}
            {reviewingRequest && (
                <ReopenApprovalModal
                    request={reviewingRequest}
                    onApprove={handleApproveReopen}
                    onReject={handleRejectReopen}
                    onClose={() => setReviewingRequest(null)}
                />
            )}
            {duplicateWarnings.length > 0 && pendingTaskData && !viewingDuplicateTask && (
                <DuplicateWarningModal
                    duplicates={duplicateWarnings}
                    details={duplicateDetails}
                    newTaskTitle={pendingTaskData.title}
                    newTaskDescription={pendingTaskData.description}
                    onViewTask={openDuplicateTask}
                    onContinue={async () => {
                        const task = pendingTaskData;
                        await recordDuplicateDecision('continue');
                        setDuplicateWarnings([]);
                        setDuplicateDetails([]);
                        if (task) {
                            await handleNewTask(task, true);
                        }
                    }}
                    onCancel={async () => {
                        await recordDuplicateDecision('cancel');
                        setDuplicateWarnings([]);
                        setDuplicateDetails([]);
                        setPendingTaskData(null);
                        setPendingFiles([]);
                        setShowNew(false);
                    }}
                />
            )}


            {createdTaskSuccess && (
                <div className="modal-overlay" onClick={() => setCreatedTaskSuccess(null)}>
                    <div className="modal-card" style={{ maxWidth: 500, padding: '24px 28px' }} onClick={e => e.stopPropagation()}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
                            <div style={{ width: 42, height: 42, borderRadius: '50%', background: 'rgba(5, 150, 105, 0.12)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                                <CheckCircle2 size={24} color="#059669" />
                            </div>
                            <div>
                                <h3 style={{ margin: 0, fontSize: '1.1rem', color: 'var(--text-primary)' }}>Task Created Successfully</h3>
                                <p style={{ margin: '2px 0 0', fontSize: '0.8125rem', color: 'var(--text-secondary)' }}>
                                    Operational task has been recorded and assigned in STARS.
                                </p>
                            </div>
                        </div>

                        <div style={{ background: 'var(--bg-input, #f8fafc)', borderRadius: 10, border: '1px solid var(--border, #e2e8f0)', padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 20 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                                <span style={{ color: 'var(--text-secondary)' }}>Task Title</span>
                                <strong style={{ textAlign: 'right', maxWidth: 280, wordBreak: 'break-word', color: 'var(--text-primary)' }}>{createdTaskSuccess.title}</strong>
                            </div>
                            {createdTaskSuccess.taskNumber && (
                                <>
                                    <div style={{ height: 1, background: 'var(--border, #e2e8f0)' }} />
                                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                                        <span style={{ color: 'var(--text-secondary)' }}>Task Number</span>
                                        <strong style={{ fontFamily: 'monospace', color: 'var(--teal, #00A99D)' }}>{createdTaskSuccess.taskNumber}</strong>
                                    </div>
                                </>
                            )}
                            <div style={{ height: 1, background: 'var(--border, #e2e8f0)' }} />
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                                <span style={{ color: 'var(--text-secondary)' }}>Priority SLA</span>
                                <strong style={{ color: createdTaskSuccess.priority === 'Urgent' ? '#dc2626' : 'var(--text-primary)' }}>{createdTaskSuccess.priority}</strong>
                            </div>
                            <div style={{ height: 1, background: 'var(--border, #e2e8f0)' }} />
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                                <span style={{ color: 'var(--text-secondary)' }}>Assigned Target</span>
                                <strong>{createdTaskSuccess.assigneeName}</strong>
                            </div>
                            {createdTaskSuccess.isDelivery && (
                                <>
                                    <div style={{ height: 1, background: 'var(--border, #e2e8f0)' }} />
                                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                                        <span style={{ color: 'var(--text-secondary)' }}>DMS Dispatch</span>
                                        <strong style={{ color: 'var(--teal, #00A99D)' }}>
                                            {createdTaskSuccess.waybillNo ? `Waybill: ${createdTaskSuccess.waybillNo}` : 'DMS Delivery Linked'}
                                        </strong>
                                    </div>
                                    {createdTaskSuccess.recipientName && (
                                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--text-secondary)' }}>
                                            <span>Recipient</span>
                                            <span>{createdTaskSuccess.recipientName}</span>
                                        </div>
                                    )}
                                </>
                            )}
                        </div>

                        <button
                            type="button"
                            className="btn btn-primary"
                            style={{ width: '100%', padding: '10px 0', fontSize: 13.5, fontWeight: 600 }}
                            onClick={() => setCreatedTaskSuccess(null)}
                        >
                            Done
                        </button>
                    </div>
                </div>
            )}

            <ConfirmationModal
                isOpen={confirmModal.isOpen}
                variant={confirmModal.variant}
                title={confirmModal.title}
                description={confirmModal.description}
                confirmLabel={confirmModal.confirmLabel}
                cancelLabel={confirmModal.cancelLabel}
                onConfirm={confirmModal.onConfirm}
                onCancel={() => setConfirmModal(CONFIRM_CLOSED)}
            />
        </div>
    );
}