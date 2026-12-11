import React, { useEffect, useState, useRef, useMemo, useCallback } from 'react';
import SpeedexLogo from '../../assets/SpeedexLogo.jpg';
import {
    Users,
    Award,
    ClipboardList,
    CheckCircle2,
    AlertCircle,
    Package,
    LayoutDashboard,
    Truck,
    BarChart3,
    UserCircle2,
    X,
    Save,
    Loader2,
    Plus,
    Pencil,
    Archive,
    Trash2,
    Search,
    Phone,
    Shield,
    Hash,
    ChevronLeft,
    ChevronRight,
    ChevronDown,
    ChevronUp,
    Lock,
    LockOpen,
    Eye,
    EyeOff,
    Clock,
    Calendar,
    Filter,
    Copy,
    LogOut,
    Settings,
    Activity,
    FileText,
    Mail,
    Download,
    RefreshCw,
    GitBranch,
    Bell,
    Megaphone,
    Lightbulb,
    Info,
    PieChart as PieChartIcon,
    TrendingUp,
    Zap,
    FileSpreadsheet,
} from 'lucide-react';
import jsPDF from 'jspdf';
import html2canvas from 'html2canvas';
import { BarChart, Bar, PieChart, Pie, Cell, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend, LabelList } from 'recharts';
import './SystemAdmin_Dashboard.css';
import { useNavigate } from 'react-router-dom';
import { useToast } from '../../components/Toast/Toast';
import AuthenticatorSetupCard from '../../components/AuthenticatorSetupCard/AuthenticatorSetupCard';
import TrustedDevicesCard from '../../components/TrustedDevicesCard/TrustedDevicesCard';
import { resolveIncrementalTitlePreview } from '../../services/taskTitleUtils';
import {
    useAiTextSuggestion,
    AiTextSuggestButton,
    AiTextSuggestPreview,
} from '../../components/AiTextSuggestControl/AiTextSuggestControl';
import SearchBar from '../../components/ui/SearchBar';
import EmptyState from '../../components/ui/EmptyState';
import ErrorBanner from '../../components/ui/ErrorBanner';
import ExportDropdown from '../../components/ui/ExportDropdown';
import StatusBadge from '../../components/ui/StatusBadge';
import RoleBadge from '../../components/ui/RoleBadge';
import Select from '../../components/ui/Select';
import SearchableSelect from '../../components/ui/SearchableSelect';
import Pagination from '../../components/ui/Pagination';
import FormModal from '../../components/FormModal/FormModal';
import EmployeeDetailPanel from './EmployeeDetailPanel/EmployeeDetailPanel';
import TaskTemplatesTab from '../OpAdmin_Dashboard/TaskTemplates/TaskTemplatesTab';
import { autoCorrectEmail, cleanEmail } from '../../utils/emailHelper';
import { emailChangeNotice, storeEmailState } from '../../utils/pendingEmail';
import PendingEmailNotice from '../../components/PendingEmailNotice/PendingEmailNotice';
import { usePreventBackNav } from '../../components/Auth/usePreventBackNav';
import ConfirmationModal from '../../components/ConfirmationModal/ConfirmationModal';
import { SystemAccessConfigCard, DepartmentOption, JobPositionOption, getRolesForPosition, getFomsRoleForPosition, getDmsRoleForPosition } from '../../components/SystemAccessConfigCard/SystemAccessConfigCard';
import { ManagerPasswordGateModal } from '../../components/ManagerPasswordGateModal/ManagerPasswordGateModal';
import RoleManagementTab, { DepartmentResponseDTO, JobPositionResponseDTO } from './RoleManagementTab/RoleManagementTab';
import GlobalHeader from '../../components/GlobalHeader/GlobalHeader';
import Sidebar from '../../components/Sidebar/Sidebar';
import StatusCard from '../../components/StatusCard/StatusCard';
import ActionButton from '../../components/ActionButton/ActionButton';
import DataTable, { ActionsDropdown, DropdownAction } from '../../components/ui/DataTable';
import DateRangePicker from '../../components/ui/DateRangePicker';
import SubTabNav from '../../components/ui/SubTabNav';
import OrgStructureTab from './OrgStructureTab/OrgStructureTab';
import ReportsErrorBoundary from '../../components/ReportsErrorBoundary/ReportsErrorBoundary';
import { ReportsTab, TeamTab, TeamMember, normalizeCoordinatorPriority } from '../OpAdmin_Dashboard/OpAdmin_Dashboard';
import { EvaluationTemplateTab, PerformanceReviewTab } from '../OpAdmin_Dashboard/PerformanceEvaluation';
import { KpiConfigurationTab } from '../OpAdmin_Dashboard/KpiConfiguration';
import TaskManager from '../../components/TaskManager/TaskManager';
import TaskSummaryTab from './TaskSummaryTab';
import AnnouncementsTab from '../../components/AnnouncementsTab/AnnouncementsTab';
import AnnouncementBanner from '../../components/AnnouncementsTab/AnnouncementBanner';
import TaskView, { TaskViewTask } from '../../components/TaskView/TaskView';
import DmsDeliveryTab from '../../components/DmsDeliveryTab/DmsDeliveryTab';
import PreDeliveryTab, { DmsPendingOrder } from '../../components/PreDeliveryTab/PreDeliveryTab';
import NotificationsTab from '../../components/NotificationsTab/NotificationsTab';
import { mapApiNotificationToHeaderItem, subscribeNotificationsUpdated } from '../../components/NotificationsTab/notificationMapper';
import SessionsTab from '../../components/SessionsTab/SessionsTab';
import api from '../../api';
import { aiService, SuitabilityResponseDTO } from '../../services/aiService';
import { suitabilityCache, reRankSuitabilityItems } from '../../services/suitabilityCache';
import { performLogout, getTabAuthItem, setTabAuthItem } from '../../components/Auth/authRedirect';
import BiomarkerDashboard from '../EmergingTechAI/BiomarkerDashboard';
import AIAssignmentView from '../EmergingTechAI/AIAssignmentView';
import { AI_ANALYTICS_ENABLED } from '../../config/features';
import { FomsFinancialMetricsView, FomsEndorsementItem } from '../../components/FomsFinancialMetrics';
import type { FomsDashboardFinancialSummary } from '../../components/FomsFinancialMetrics/types';
import { formatDateOnly, parseLocalDate } from '../../utils/dateUtils';
import { formatDriverDisplay } from '../../utils/driverUtils';
import { recordCreatedDmsOrder, syncDmsTaskCompleted } from '../../utils/dmsSyncUtils';
import type { TaskCreationIntegrationContext } from '../../types/taskCreationIntegration';

const getLocalMockTasks = (): any[] => {
    if (!import.meta.env.DEV) return [];
    const mods = import.meta.glob('./localMockTasks.ts', { eager: true }) as Record<string, { LOCAL_MOCK_TASKS?: any[] }>;
    return mods['./localMockTasks.ts']?.LOCAL_MOCK_TASKS ?? [];
};

// ─── Types ────────────────────────────────────────────────────────────────────

type NavTab =
    | 'dashboard'
    | 'employees'
    | 'delivery'
    | 'pre_delivery'
    | 'finance'
    | 'settings'
    | 'roles'
    | 'reports'
    | 'announcements'
    | 'notifications'
    | 'sessions'
    | 'activity_logs'
    | 'tasks'
    | 'team'
    | 'profile'
    | 'org-structure'
    | 'biomarker'
    | 'evaluation_templates'
    | 'performance_reviews'
    | 'kpi_configuration';

// ─── Updated Types ────────────────────────────────────────────────────────────

interface EmployeeRegisterDTO {
    employeeNumber: string;
    firstName: string;
    middleName: string;
    lastName: string;
    suffix: string;
    contactNumber: string;
    email: string;
    departmentId: string;
    jobPositionId: string;
    role: string;
    employmentStatus: string;
    hireDate: string;
    targetSystems: string[];
    targetSystem?: string;
    dmsRole?: string;
    dmsAreas?: string[];
    fomsRole?: string;
}

interface FieldError {
    firstName?: string;
    middleName?: string;
    lastName?: string;
    suffix?: string;
    email?: string;
    departmentId?: string;
    jobPositionId?: string;
    role?: string;
    contactNumber?: string;
    employmentStatus?: string;
    hireDate?: string;
    targetSystems?: string;
    dmsRole?: string;
    dmsAreas?: string;
    fomsRole?: string;
}

type FormState = EmployeeRegisterDTO;

const EMPTY_FORM: FormState = {
    employeeNumber: '',
    firstName: '',
    middleName: '',
    lastName: '',
    suffix: '',
    contactNumber: '',
    email: '',
    departmentId: '',
    jobPositionId: '',
    role: '',
    employmentStatus: 'Regular',
    hireDate: new Date().toISOString().split('T')[0],
    targetSystems: ['STARS'],
    targetSystem: 'STARS',
    dmsRole: 'Encoder',
    dmsAreas: ['Manila'],
    fomsRole: 'Accountant',
};

interface ActivityLog {
    activityLogId: string;
    /** Raw UUID of the actor — displayed as User ID */
    userId: string;
    accountId: string;
    firstName: string;
    middleName?: string;
    lastName: string;
    suffix?: string;
    activityType: string;
    description: string;
    createdAt: string;
    actorRole?: string;
    /** Affected record: entity name + optional entity ID */
    targetEntity?: string;
    targetEntityId?: string;
    /** IP address of the request */
    ipAddress?: string;
    oldValue?: string | null;
    newValue?: string | null;
}

export interface RecentEmployee {
    id?: string;
    isEmailVerified?: boolean;
    employeeNumber: string;
    employeeName: string;
    firstName?: string;
    middleName?: string;
    lastName?: string;
    suffix?: string;
    contactNumber: string;
    role: string;
    accountStatus: string;
    presenceStatus?: string;
    /** Verified address; a requested change waits in pendingEmail until its link is redeemed. */
    email?: string;
    pendingEmail?: string | null;
    pendingEmailRequestedAt?: string | null;
    departmentName?: string;
    departmentId?: string;
    jobPositionName?: string;
    jobPositionId?: string;
    allowedSystems?: string;
    targetSystems?: string[];
    dmsRole?: string;
    dmsAreas?: string[];
    fomsRole?: string;
    employmentStatus?: string;
    hireDate?: string;
    /** Temporary login lockout end (ISO, UTC); null/absent when not locked. */
    lockoutEndUtc?: string | null;
    lockoutTier?: number;
    isTemporarilyLocked?: boolean;
    attachments?: Array<{
        employeeAttachmentId: string;
        fileName: string;
        fileUrl: string;
        contentType: string;
        fileSize: number;
    }>;
}



// ─── Temporary login lockout (Manager early unlock) ────────────────────────────

function parseUtcMs(value: string): number {
    // The API sends UTC; tolerate a missing zone designator so it is never read as local time.
    const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value);
    return new Date(hasZone ? value : `${value}Z`).getTime();
}

/** Seconds left on an employee's temporary login lockout, or 0 when not locked. */
export function getTemporaryLockoutSecondsLeft(emp: Pick<RecentEmployee, 'lockoutEndUtc'>, now: number = Date.now()): number {
    if (!emp.lockoutEndUtc) return 0;
    const endMs = parseUtcMs(emp.lockoutEndUtc);
    return Number.isFinite(endMs) && endMs > now ? Math.ceil((endMs - now) / 1000) : 0;
}

/** PATCH /api/User/{id}/unlock (Manager only); resolves the user id from the employee number when missing. */
export async function unlockEmployeeAccount(emp: Pick<RecentEmployee, 'id' | 'employeeNumber'>): Promise<void> {
    let userId = emp.id;
    if (!userId) {
        const lookupRes = await api.get(`/api/User/employee-number/${encodeURIComponent(emp.employeeNumber)}`);
        userId = lookupRes.data?.data?.id ?? lookupRes.data?.id;
    }
    if (!userId) throw new Error('Employee not found.');
    const res = await api.patch(`/api/User/${userId}/unlock`);
    if (res?.data?.isSuccess === false) {
        throw new Error(res.data.message || 'Failed to unlock the account.');
    }
}

function TemporaryLockBadge({ secondsLeft }: { secondsLeft: number }) {
    const minutesLeft = Math.max(1, Math.ceil(secondsLeft / 60));
    return (
        <span
            data-testid="temporary-lock-badge"
            title="Temporary login lockout after repeated failed sign-in attempts. It expires on its own."
            style={{
                display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 8px', borderRadius: 999,
                fontSize: 11, fontWeight: 600, whiteSpace: 'nowrap',
                color: 'var(--status-pending, #d97706)', background: 'var(--status-pending-bg, rgba(217, 119, 6, 0.1))',
            }}
        >
            <Lock size={11} /> Temporarily Locked ({minutesLeft}m left)
        </span>
    );
}

// ─── ConfirmModal state shape ─────────────────────────────────────────────────

interface ConfirmModalState {
    isOpen: boolean;
    variant: 'danger' | 'warning' | 'info' | 'success' | 'neutral';
    title: string;
    description: React.ReactNode;
    notice?: string;
    confirmLabel?: string;
    cancelLabel?: string;
    isLoading?: boolean;
    extraContent?: React.ReactNode;
    onConfirm: () => void;
}

const CONFIRM_CLOSED: ConfirmModalState = {
    isOpen: false,
    variant: 'neutral',
    title: '',
    description: '',
    onConfirm: () => { },
};

// ─── Constants ────────────────────────────────────────────────────────────────


const SYSTEM_ROLES = ['Manager', 'Coordinator', 'Dispatcher', 'Encoder', 'Courier', 'Accountant'];

const DEPARTMENTS = [
    'Operations',
    'Logistics',
    'Finance',
    'Human Resources',
    'Information Technology',
    'Customer Service',
    'Administration',
];

const POSITIONS: Record<string, string[]> = {
    'Operations': ['Operations Manager', 'Operations Coordinator', 'Operations Analyst'],
    'Logistics': ['Logistics Coordinator', 'Delivery Driver', 'Warehouse Staff'],
    'Finance': ['Finance Manager', 'Accountant', 'Finance Analyst'],
    'Human Resources': ['HR Manager', 'HR Coordinator', 'Recruiter'],
    'Information Technology': ['IT Manager', 'System Administrator', 'Developer', 'IT Support'],
    'Customer Service': ['Customer Service Manager', 'Customer Service Representative'],
    'Administration': ['Administrative Officer', 'Encoder', 'Data Entry Specialist'],
};

const EMPLOYMENT_STATUSES = ['Regular', 'Probationary', 'Contractual'];

export function getRolesForPosition(positionName?: string, allRoles: string[] = SYSTEM_ROLES): string[] {
    if (!positionName) return allRoles;
    const lower = positionName.toLowerCase().trim();

    if (lower.includes('encoder') || lower.includes('data entry')) {
        const match = allRoles.filter(r => r.toLowerCase() === 'encoder');
        return match.length > 0 ? match : ['Encoder'];
    }
    if (lower.includes('courier') || lower.includes('driver') || lower.includes('delivery')) {
        const match = allRoles.filter(r => r.toLowerCase() === 'courier');
        return match.length > 0 ? match : ['Courier'];
    }
    if (lower.includes('dispatcher') || lower.includes('dispatch')) {
        const match = allRoles.filter(r => r.toLowerCase() === 'dispatcher');
        return match.length > 0 ? match : ['Dispatcher'];
    }
    if (lower.includes('accountant') || lower.includes('accounting') || lower.includes('finance analyst')) {
        const match = allRoles.filter(r => r.toLowerCase() === 'accountant');
        return match.length > 0 ? match : ['Accountant'];
    }
    if (lower.includes('manager')) {
        const match = allRoles.filter(r => r.toLowerCase() === 'manager');
        return match.length > 0 ? match : ['Manager'];
    }
    if (
        lower.includes('coordinator') ||
        lower.includes('lead') ||
        lower.includes('specialist') ||
        lower.includes('analyst') ||
        lower.includes('admin') ||
        lower.includes('officer') ||
        lower.includes('representative') ||
        lower.includes('recruiter') ||
        lower.includes('developer') ||
        lower.includes('support')
    ) {
        const match = allRoles.filter(r => r.toLowerCase() === 'coordinator');
        return match.length > 0 ? match : ['Coordinator'];
    }

    const directMatch = allRoles.filter(r => lower.includes(r.toLowerCase()));
    if (directMatch.length > 0) return directMatch;

    return allRoles;
}

const PAGE_SIZE = 10;

const NAV_GROUPS = [
    {
        label: 'MAIN MENU',
        items: [
            { tab: 'dashboard' as NavTab, icon: 'LayoutDashboard', label: 'Dashboard' },
            { tab: 'employees' as NavTab, icon: 'Users', label: 'Manage Employee' },
        ],
    },
    {
        label: 'INTEGRATION',
        items: [
            { tab: 'delivery' as NavTab, icon: 'FileText', label: 'Delivery Summary' },
            { tab: 'tasks' as NavTab, icon: 'ClipboardList', label: 'Task Management' },
            { tab: 'finance' as NavTab, icon: 'BarChart3', label: 'Client Financial Status' },
        ],
    },
    {
        label: 'REPORTS',
        items: [
            { tab: 'reports' as NavTab, icon: 'BarChart3', label: 'Reports' },
        ],
    },
    {
        label: 'SYSTEM',
        items: [
            { tab: 'announcements' as NavTab, icon: 'Megaphone', label: 'Announcements' },
            { tab: 'settings' as NavTab, icon: 'Settings', label: 'Settings' },
            { tab: 'org-structure' as NavTab, icon: 'GitBranch', label: 'Organizational Structure' },
            { tab: 'notifications' as NavTab, icon: 'Bell', label: 'Notifications' },
            { tab: 'activity_logs' as NavTab, icon: 'Activity', label: 'Activity Logs' },
        ],
    },
];





// ─── Helpers ──────────────────────────────────────────────────────────────────

const buildDisplayName = (
    firstName: string,
    middleName: string,
    lastName: string,
    suffix: string
): string => {
    return [firstName, middleName, lastName, suffix]
        .map(s => s.trim())
        .filter(Boolean)
        .join(' ');
};

const getEmployeeDisplayName = (emp: RecentEmployee): string => {
    if (emp.firstName || emp.lastName) {
        return buildDisplayName(
            emp.firstName ?? '',
            emp.middleName ?? '',
            emp.lastName ?? '',
            emp.suffix ?? ''
        );
    }
    return emp.employeeName ?? '';
};

// ─── Audit log helpers ───────────────────────────────────────────────────────

const AUDIT_ACTION_LABELS: Record<string, string> = {
    Login: 'Login',
    Logout: 'Logout',
    Create: 'Create',
    Read: 'Read',
    Update: 'Update',
    Delete: 'Delete',
    StatusChange: 'Status Change',
    Upload: 'Upload',
    Export: 'Export',
    AccessDenied: 'Access Denied',
    BlockedAction: 'Blocked Action',
    DuplicateOverride: 'Duplicate Override',
};

const formatActionType = (raw?: string): string => {
    if (!raw) return '—';
    if (AUDIT_ACTION_LABELS[raw]) return AUDIT_ACTION_LABELS[raw];
    return raw.replace(/([A-Z])/g, ' $1').trim();
};

const getAuditBadgeStyle = (raw: string, isBiomarker: boolean): { background: string; color: string } => {
    if (isBiomarker) return { background: '#ede9fe', color: '#6d28d9' };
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

const getActivityDescription = (log: any): string => {
    const desc = (log.description || log.Description || log.activityDescription || log.details || log.message || '').trim();
    if (desc) return desc;

    const empName = [log.firstName, log.middleName, log.lastName, log.suffix].filter(Boolean).join(' ');
    const actor = empName || log.actorName || log.userName || (log.userId ? 'A user' : 'System');
    const action = formatActionType(log.activityType || log.actionType);
    const entity = log.targetEntity || 'record';

    const actionKey = String(log.activityType || log.actionType || '');
    switch (actionKey) {
        case 'Create':
            return `${actor} created new ${entity.toLowerCase()}`;
        case 'Update':
            return `${actor} updated ${entity.toLowerCase()}`;
        case 'Delete':
            return `${actor} deleted ${entity.toLowerCase()}`;
        case 'StatusChange':
            return `${actor} changed ${entity.toLowerCase()} status${log.newValue ? ` to "${log.newValue}"` : ''}`;
        case 'Login':
            return `${actor} logged into the system`;
        case 'Logout':
            return `${actor} logged out`;
        case 'Upload':
            return `${actor} uploaded attachment for ${entity.toLowerCase()}`;
        case 'Export':
            return `${actor} exported ${entity.toLowerCase()} report data`;
        case 'AccessDenied':
            return `Unauthorized access attempt to ${entity}`;
        case 'BlockedAction':
            return `Blocked action attempt on ${entity}`;
        case 'DuplicateOverride':
            return `${actor} confirmed duplicate task override`;
        default:
            return `${actor} performed ${action} on ${entity}`;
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
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 11, fontFamily: 'monospace', whiteSpace: 'nowrap' }}>
            {oldValue ? <span title={String(oldValue)}>Old: {fmtChangeValue(oldValue)}</span> : null}
            {newValue ? <span title={String(newValue)}>New: {fmtChangeValue(newValue)}</span> : null}
        </div>
    );
};

function validate(form: FormState): FieldError {
    const errs: FieldError = {};

    // First Name
    if (!form.firstName.trim()) {
        errs.firstName = 'First name is required.';
    } else if (!/^[\p{L}\s\-']+$/u.test(form.firstName.trim())) {
        errs.firstName = 'Letters and spaces only.';
    } else if (form.firstName.trim().length > 50) {
        errs.firstName = 'Max 50 characters.';
    }

    // Middle Name (optional)
    if (form.middleName.trim() && !/^[\p{L}\s\-']+$/u.test(form.middleName.trim())) {
        errs.middleName = 'Letters and spaces only.';
    } else if (form.middleName.trim().length > 50) {
        errs.middleName = 'Max 50 characters.';
    }

    // Last Name
    if (!form.lastName.trim()) {
        errs.lastName = 'Last name is required.';
    } else if (!/^[\p{L}\s\-']+$/u.test(form.lastName.trim())) {
        errs.lastName = 'Letters and spaces only.';
    } else if (form.lastName.trim().length > 50) {
        errs.lastName = 'Max 50 characters.';
    }

    // Email
    const email = form.email.trim();
    if (!email) {
        errs.email = 'Email address is required.';
    } else if (email.length > 100) {
        errs.email = 'Email must not exceed 100 characters.';
    } else if (!/^[a-zA-Z0-9._+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}$/.test(email)) {
        errs.email = 'Enter a valid email address.';
    }

    // Target Systems Validation
    const selectedSystems = form.targetSystems || [];
    if (selectedSystems.length === 0) {
        errs.targetSystems = 'Please select at least one operational system.';
    }

    // STARS specific validations
    if (selectedSystems.includes('STARS')) {
        if (!form.departmentId) errs.departmentId = 'Please select a department for STARS.';
        if (!form.jobPositionId) errs.jobPositionId = 'Please select a position for STARS.';
        if (!form.role) errs.role = 'Please select a system role for STARS.';
    }

    // DMS specific validations
    if (selectedSystems.includes('DMS')) {
        if (!form.dmsRole) errs.dmsRole = 'Please select a DMS role.';
        if (!form.dmsAreas || form.dmsAreas.length === 0 || !form.dmsAreas[0]?.trim()) {
            errs.dmsAreas = 'At least one delivery hub / service area is required.';
        }
    }

    // FOMS specific validations
    if (selectedSystems.includes('FOMS')) {
        if (!form.fomsRole) errs.fomsRole = 'Please select a FOMS role.';
    }

    // Contact Number
    const contact = form.contactNumber.trim();
    if (!contact) {
        errs.contactNumber = 'Contact number is required.';
    } else if (!/^09\d{9}$/.test(contact)) {
        errs.contactNumber = 'Enter a valid PH mobile number (09123456789).';
    }

    // Employment Status
    if (!form.employmentStatus) {
        errs.employmentStatus = 'Please select an employment status.';
    }

    // Hire Date
    if (!form.hireDate) {
        errs.hireDate = 'Hire date is required.';
    }

    return errs;
}

const toBackendRole = (role: string) => {
    const roleMap: Record<string, number> = {
        Manager: 0, Coordinator: 1, Dispatcher: 2,
        Encoder: 3, Courier: 4, Accountant: 5,
    };
    return roleMap[role] ?? 3; // default to Encoder (3)
};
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

const fmtDate = (d: string): string => {
    if (!d) return '—';
    return new Date(d + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
};

const calcDays = (start: string, end: string): number =>
    Math.round((new Date(end).getTime() - new Date(start).getTime()) / 86400000) + 1;

const formatBytes = (bytes: number) => {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const dm = 2;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i];
};

const getInitials = (name: string): string => {
    if (!name) return 'SA';
    const cleanName = name.trim();
    const parts = cleanName.split(/\s+/);
    if (parts.length >= 2) {
        return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
    }
    return cleanName.slice(0, 2).toUpperCase();
};

const getStatusBadgeClass = (status?: string): string => {
    const s = (status ?? 'Active').toLowerCase();
    if (s === 'pending verification') return 'pending-badge';
    if (s === 'on leave' || s === 'locked') return 'locked';
    return s;
};

// ─── Shared Pagination Helper ─────────────────────────────────────────────────

function getPageNumbers(total: number, current: number): (number | '...')[] {
    const pages: (number | '...')[] = [];
    if (total <= 5) {
        for (let i = 1; i <= total; i++) pages.push(i);
    } else {
        pages.push(1);
        if (current > 3) pages.push('...');
        const start = Math.max(2, current - 1);
        const end = Math.min(total - 1, current + 1);
        for (let i = start; i <= end; i++) pages.push(i);
        if (current < total - 2) pages.push('...');
        pages.push(total);
    }
    return pages;
}

// ─── Add Employee Modal ───────────────────────────────────────────────────────

interface AddEmployeeModalProps {
    onClose: () => void;
    onSuccess: (employee: RecentEmployee) => void;
}

// Employee IDs are `AAA-NNN`: a 3-letter uppercase prefix and a 1-based sequence assigned by the server.
const EMPLOYEE_ID_PREFIX_PATTERN = /^[A-Z]{3}$/;
const EMPLOYEE_ID_PATTERN = /^[A-Z]{3}-([0-9]{3,})$/;
const DEFAULT_EMPLOYEE_ID_PREFIX = 'EMP';
const EMPLOYEE_ID_PREFIX_SUGGESTIONS = ['EMP', 'MGR', 'CRD', 'DSP', 'ENC', 'ACC', 'CRR'] as const;

/** Keeps letters only, uppercased, at most 3 (covers Caps Lock off and pasted text). */
export const sanitizeEmployeeIdPrefix = (raw: string): string =>
    raw.replace(/[^a-zA-Z]/g, '').toUpperCase().slice(0, 3);

/** True for `AAA-NNN` IDs with a sequence of at least 1 (`EMP-000` is rejected). */
export const isValidNewEmployeeNumber = (value: string): boolean => {
    const match = EMPLOYEE_ID_PATTERN.exec(value);
    return !!match && Number(match[1]) >= 1;
};


export function AddEmployeeModal({ onClose, onSuccess }: AddEmployeeModalProps) {
    const [form, setForm] = useState<FormState>({ ...EMPTY_FORM });
    const [errors, setErrors] = useState<FieldError>({});
    const [dirty, setDirty] = useState(false);
    const [systemAccessCollapsed, setSystemAccessCollapsed] = useState(false);
    const [showDiscardConfirm, setShowDiscardConfirm] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [apiError, setApiError] = useState('');
    const [successData, setSuccessData] = useState<{ employeeNumber: string } | null>(null);
    const [empPrefix, setEmpPrefix] = useState(DEFAULT_EMPLOYEE_ID_PREFIX);
    const [empNumRetry, setEmpNumRetry] = useState(0);
    const [empNumLoading, setEmpNumLoading] = useState(true);
    const [empNumError, setEmpNumError] = useState('');
    const isEmpPrefixValid = EMPLOYEE_ID_PREFIX_PATTERN.test(empPrefix);
    const [departments, setDepartments] = useState<DepartmentResponseDTO[]>([]);
    const [jobPositions, setJobPositions] = useState<JobPositionResponseDTO[]>([]);
    const [availableRoles, setAvailableRoles] = useState<string[]>(['Manager', 'Coordinator', 'Dispatcher', 'Encoder', 'Courier', 'Accountant']);
    const [loadingOrg, setLoadingOrg] = useState(true);
    const { success } = useToast();
    const [showRegisterConfirm, setShowRegisterConfirm] = useState(false);
    const [gatePassword, setGatePassword] = useState('');
    const [gateError, setGateError] = useState('');
    const [gateLoading, setGateLoading] = useState(false);
    const [showGatePassword, setShowGatePassword] = useState(false);

    useEffect(() => {
        const loadOrgData = async () => {
            setLoadingOrg(true);
            try {
                const [dRes, pRes, rRes] = await Promise.all([
                    api.get('/api/Department'),
                    api.get('/api/job-positions'),
                    api.get('/api/Role')
                ]);

                const deptsData = dRes.data;
                const posData = pRes.data;
                const rolesData = rRes.data;

                const rawDepts = Array.isArray(deptsData) ? deptsData : (deptsData.data?.items ?? (Array.isArray(deptsData.data) ? deptsData.data : deptsData.$values ?? []));
                const rawPos = Array.isArray(posData) ? posData : (posData.data?.items ?? (Array.isArray(posData.data) ? posData.data : posData.$values ?? []));
                const rawRoles = Array.isArray(rolesData) ? rolesData : (rolesData.data?.items ?? (Array.isArray(rolesData.data) ? rolesData.data : rolesData.$values ?? []));

                setDepartments(rawDepts.map((d: any) => ({
                    departmentId: d.id ?? d.departmentId ?? d.DepartmentId,
                    name: d.name ?? d.Name,
                    isActive: d.isActive ?? d.IsActive ?? ((d.status ?? d.Status) === 'Active'),
                    status: d.status ?? d.Status ?? 'Active'
                })).filter((d: any) => d.status === 'Active' || d.isActive !== false));

                setJobPositions(rawPos.map((p: any) => ({
                    jobPositionId: p.id ?? p.jobPositionId ?? p.JobPositionId,
                    name: p.name ?? p.Name,
                    departmentId: p.departmentId ?? p.DepartmentId,
                    isActive: p.isActive ?? p.IsActive ?? ((p.status ?? p.Status) === 'Active'),
                    status: p.status ?? p.Status ?? 'Active'
                })).filter((p: any) => p.status === 'Active' || p.isActive !== false));

                setAvailableRoles(rawRoles.map((r: any) => toDisplayRole(r.displayName ?? r.DisplayName ?? r.name ?? r.Name)));
            } catch (err) {
                console.error('Error loading organization data:', err);
            } finally {
                setLoadingOrg(false);
            }
        };
        loadOrgData();
    }, []);

    // Fetch the next ID for the current prefix (debounced; stale requests are aborted).
    useEffect(() => {
        // Drop the previous preview right away so an ID for another prefix can never be submitted.
        setForm(prev => (prev.employeeNumber ? { ...prev, employeeNumber: '' } : prev));
        setEmpNumError('');
        if (!EMPLOYEE_ID_PREFIX_PATTERN.test(empPrefix)) {
            setEmpNumLoading(false);
            return;
        }

        setEmpNumLoading(true);
        const controller = new AbortController();
        const timer = setTimeout(async () => {
            try {
                const res = await api.get<any>(
                    `/api/User/next-employee-number?prefix=${encodeURIComponent(empPrefix)}`,
                    { signal: controller.signal }
                );
                const next = String(res.data?.data ?? res.data ?? '').trim().toUpperCase();
                if (!isValidNewEmployeeNumber(next) || !next.startsWith(`${empPrefix}-`)) {
                    throw new Error(`Unexpected employee number "${next}" for prefix ${empPrefix}.`);
                }
                setForm(prev => ({ ...prev, employeeNumber: next }));
            } catch (err) {
                if (controller.signal.aborted) return;
                console.error('Error generating employee number:', err);
                setEmpNumError('Could not generate employee number. Please try again.');
            } finally {
                if (!controller.signal.aborted) setEmpNumLoading(false);
            }
        }, 200);

        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [empPrefix, empNumRetry]);

    const handlePrefixChange = (raw: string) => {
        const next = sanitizeEmployeeIdPrefix(raw);
        setDirty(true);
        setApiError('');
        setEmpPrefix(next);
    };

    // Derive available positions based on selected department
    const availablePositions = form.departmentId
        ? jobPositions.filter(p => p.departmentId === form.departmentId)
        : [];

    const selectedPosition = jobPositions.find(p => p.jobPositionId === form.jobPositionId);
    const allowedRoles = form.jobPositionId
        ? getRolesForPosition(selectedPosition?.name, availableRoles)
        : [];

    const validateField = (key: keyof FormState, value: string): string => {
        switch (key) {
            case 'firstName': {
                const v = value.trim();
                if (!v) return 'First name is required.';
                if (!/^[\p{L}\s\-']+$/u.test(v)) return 'Letters and spaces only.';
                if (v.length > 50) return 'Max 50 characters.';
                return '';
            }
            case 'middleName': {
                const v = value.trim();
                if (v && !/^[\p{L}\s\-']+$/u.test(v)) return 'Letters and spaces only.';
                if (v.length > 50) return 'Max 50 characters.';
                return '';
            }
            case 'lastName': {
                const v = value.trim();
                if (!v) return 'Last name is required.';
                if (!/^[\p{L}\s\-']+$/u.test(v)) return 'Letters and spaces only.';
                if (v.length > 50) return 'Max 50 characters.';
                return '';
            }
            case 'email': {
                const v = value.trim();
                if (!v) return 'Email address is required.';
                if (v.length > 100) return 'Email must not exceed 100 characters.';
                if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) return 'Enter a valid email address.';
                return '';
            }
            case 'departmentId':
                return (form.targetSystems?.includes('STARS') && !value) ? 'Please select a department.' : '';
            case 'jobPositionId':
                return (form.targetSystems?.includes('STARS') && !value) ? 'Please select a position.' : '';
            case 'role':
                return (form.targetSystems?.includes('STARS') && !value) ? 'Please select a system role.' : '';
            case 'hireDate':
                return !value ? 'Hire date is required.' : '';
            case 'contactNumber': {
                const v = value.trim();
                if (!v) return 'Contact number is required.';
                if (!/^09\d{9}$/.test(v)) return 'Enter a valid PH mobile number (09123456789).';
                return '';
            }
            default:
                return '';
        }
    };

    const handleChange = (key: keyof FormState) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
        setDirty(true);
        const value = e.target.value;

        // If department changes, reset position and role
        if (key === 'departmentId') {
            setForm(prev => ({ ...prev, departmentId: value, jobPositionId: '', role: '' }));
            setErrors(prev => ({ ...prev, departmentId: value ? undefined : 'Please select a department.', jobPositionId: undefined, role: undefined }));
            setApiError('');
            return;
        }

        // If position changes, dynamically filter role and auto-select
        if (key === 'jobPositionId') {
            const pos = jobPositions.find(p => p.jobPositionId === value);
            const rolesForPos = value ? getRolesForPosition(pos?.name, availableRoles) : [];
            let autoRole = form.role;
            if (rolesForPos.length > 0 && (!rolesForPos.includes(form.role) || !form.role)) {
                autoRole = rolesForPos[0];
            }
            const autoFomsRole = getFomsRoleForPosition(pos?.name);
            const autoDmsRole = getDmsRoleForPosition(pos?.name);

            setForm(prev => ({
                ...prev,
                jobPositionId: value,
                role: autoRole,
                fomsRole: autoFomsRole || prev.fomsRole,
                dmsRole: autoDmsRole || prev.dmsRole,
            }));
            setErrors(prev => ({
                ...prev,
                jobPositionId: value ? undefined : 'Please select a position.',
                role: autoRole ? undefined : (value ? 'Please select a system role.' : undefined)
            }));
            setApiError('');
            return;
        }

        setForm(prev => ({ ...prev, [key]: value }));
        setApiError('');
        const errMsg = validateField(key, value);
        setErrors(prev => ({ ...prev, [key]: errMsg || undefined }));
    };

    const doRegister = async () => {
        setSubmitting(true);
        setApiError('');
        try {
            const targetSystems = (form.targetSystems && form.targetSystems.length > 0)
                ? form.targetSystems
                : [form.targetSystem || 'STARS'];

            const isStars = targetSystems.includes('STARS');
            const isDms = targetSystems.includes('DMS');
            const isFoms = targetSystems.includes('FOMS');

            const cleanMail = cleanEmail(form.email);

            const res = await api.post('/api/User/register', {
                employeeNumber: form.employeeNumber.trim().toUpperCase(),
                firstName: form.firstName.trim() || 'New',
                middleName: form.middleName.trim() || null,
                lastName: form.lastName.trim() || 'Employee',
                suffix: form.suffix.trim() || null,
                contactNumber: form.contactNumber || null,
                role: isStars ? toBackendRole(form.role) : 3,
                starsRole: isStars ? form.role : null,
                email: cleanMail,
                departmentId: isStars ? (form.departmentId || null) : null,
                jobPositionId: isStars ? (form.jobPositionId || null) : null,
                employmentStatus: form.employmentStatus || 'Regular',
                hireDate: form.hireDate ? new Date(form.hireDate).toISOString() : null,
                targetSystems: targetSystems,
                targetSystem: targetSystems.join(','),
                dmsRole: isDms ? (form.dmsRole || 'Encoder') : undefined,
                dmsAreas: isDms ? (form.dmsAreas || ['Manila']) : undefined,
                fomsRole: isFoms ? (form.fomsRole || 'Accountant') : undefined,
            });

            const responseData = res.data;
            if (!responseData.isSuccess || !responseData.data) {
                throw new Error(responseData.message || 'Registration failed');
            }

            const data = responseData.data;
            setDirty(false);
            const fullName = [form.firstName, form.middleName, form.lastName, form.suffix].filter(Boolean).join(' ') || form.email.trim();
            onSuccess({
                employeeNumber: data.employeeNumber ?? form.employeeNumber,
                employeeName: fullName,
                firstName: form.firstName,
                middleName: form.middleName,
                lastName: form.lastName,
                suffix: form.suffix,
                contactNumber: form.contactNumber,
                role: data.role ?? form.role,
                accountStatus: 'Inactive',
                email: cleanMail,
            });
            setSuccessData({
                employeeNumber: data.employeeNumber ?? form.employeeNumber,
            });
        } catch (err: any) {
            const errorData = err.response?.data;
            const validationMsg = errorData?.errors
                ? Object.values(errorData.errors).flat().join('. ')
                : '';
            const msg = errorData?.message ?? errorData?.Message ?? validationMsg
                ?? (typeof errorData === 'string' ? errorData : '');
            setApiError(msg || err.message || 'Employee registration failed. Please try again.');
        } finally {
            setSubmitting(false);
            setShowRegisterConfirm(false);
        }
    };

    const handleSubmit = () => {
        if (submitting || empNumLoading || !isEmpPrefixValid || !isValidNewEmployeeNumber(form.employeeNumber)) return;
        const errs = validate(form);
        if (Object.keys(errs).length > 0) {
            setErrors(errs);
            if (errs.targetSystems || errs.departmentId || errs.jobPositionId || errs.role || errs.dmsRole || errs.dmsAreas || errs.fomsRole) {
                setSystemAccessCollapsed(false);
            }
            return;
        }
        setGatePassword('');
        setGateError('');
        setShowRegisterConfirm(true);
    };

    const handleConfirmRegister = async () => {
        if (!gatePassword) { setGateError('Please enter your password.'); return; }
        setGateLoading(true);
        setGateError('');
        try {
            const adminId = getTabAuthItem('employeeId') ?? '';
            const verifyRes = await api.post('/api/Auth/verify-password', { employeeID: adminId, password: gatePassword });
            const verifyData = verifyRes.data;
            if (!verifyData.isSuccess) { throw new Error(verifyData.message || verifyData.Message || 'Incorrect password.'); }
            setShowRegisterConfirm(false);
            await doRegister();
        } catch (err: any) {
            setGateError(err.response?.data?.message || err.message || 'Incorrect password. Please try again.');
        } finally {
            setGateLoading(false);
        }
    };

    // ── Error helper UI ───────────────────────────────────────────────────────
    const FieldErr = ({ msg }: { msg?: string }) =>
        msg ? (
            <span className="field-error" style={{ display: 'flex', alignItems: 'center', gap: 4, color: 'var(--status-failed)', fontSize: 11, marginTop: 4 }}>
                <AlertCircle size={12} /> {msg}
            </span>
        ) : null;

    const inputStyle = (hasErr?: string): React.CSSProperties => ({
        border: hasErr ? '1px solid var(--status-failed)' : '1px solid var(--border)',
    });

    // Detect if user has entered or modified any form fields
    const hasEnteredFormValues = useMemo(() => {
        if (dirty) return true;
        if (empPrefix !== DEFAULT_EMPLOYEE_ID_PREFIX) return true;
        if (form.firstName.trim().length > 0) return true;
        if (form.lastName.trim().length > 0) return true;
        if (form.middleName.trim().length > 0) return true;
        if (form.suffix?.trim().length > 0) return true;
        if (form.email.trim().length > 0) return true;
        if (form.contactNumber.trim().length > 0) return true;
        if (form.departmentId) return true;
        if (form.jobPositionId) return true;
        if (form.role) return true;
        if (form.targetSystems && (form.targetSystems.length !== 1 || form.targetSystems[0] !== 'STARS')) return true;
        if (form.dmsRole && form.dmsRole !== 'Encoder') return true;
        if (form.dmsAreas && form.dmsAreas.join(',') !== 'Manila') return true;
        if (form.fomsRole && form.fomsRole !== 'Accountant') return true;
        if (form.employmentStatus && form.employmentStatus !== 'Regular') return true;
        return false;
    }, [form, dirty, empPrefix]);

    // Validate that all required fields across system configurations and general profile are filled
    const isFormValidForRegistration = useMemo(() => {
        if (empNumLoading || !!empNumError || loadingOrg || submitting) {
            return false;
        }

        // Employee ID must be a 3-letter prefix plus a server-assigned sequence (never -000)
        if (!EMPLOYEE_ID_PREFIX_PATTERN.test(empPrefix)) return false;
        if (!isValidNewEmployeeNumber(form.employeeNumber) || !form.employeeNumber.startsWith(`${empPrefix}-`)) return false;

        // At least one system must be selected
        const selectedSystems = form.targetSystems || [];
        if (selectedSystems.length === 0) return false;

        // STARS requirements if selected
        if (selectedSystems.includes('STARS')) {
            if (!form.departmentId || !form.jobPositionId || !form.role) return false;
        }

        // DMS requirements if selected
        if (selectedSystems.includes('DMS')) {
            if (!form.dmsRole || !form.dmsAreas || form.dmsAreas.length === 0 || !form.dmsAreas.some(a => a.trim().length > 0)) {
                return false;
            }
        }

        // FOMS requirements if selected
        if (selectedSystems.includes('FOMS')) {
            if (!form.fomsRole) return false;
        }

        // General Employee Profile required fields
        if (!form.firstName.trim()) return false;
        if (!form.lastName.trim()) return false;
        if (!form.email.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) return false;
        if (!form.contactNumber.trim() || !/^09\d{9}$/.test(form.contactNumber.trim())) return false;
        if (!form.employmentStatus) return false;
        if (!form.hireDate) return false;

        return true;
    }, [form, empPrefix, empNumLoading, empNumError, loadingOrg, submitting]);

    const handleRequestClose = () => {
        if (hasEnteredFormValues) {
            setShowDiscardConfirm(true);
        } else {
            onClose();
        }
    };

    return (
        <div style={{ display: 'contents' }}>
            <FormModal
                isOpen={!successData}
                onClose={handleRequestClose}
                title="Add New Employee"
                subtitle="Fill in all details to register a new employee account."
                apiError={apiError}
                onSubmit={handleSubmit}
                isSubmitting={submitting}
                submitDisabled={!isFormValidForRegistration}
                submitLabel="Register Employee"
                size="xl"
                confirmOnCancel={false}
                dirty={hasEnteredFormValues}
                infoCard={form.employeeNumber ? {
                    avatarText: form.employeeNumber.split('-')[0],
                    title: `Employee #${form.employeeNumber}`,
                    subtitle: form.email || 'Enter email address below',
                    badgeText: 'NEW',
                    badgeStatus: 'Pending',
                } : undefined}
            >
                <div className="mgr-modal-hierarchy" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: 18, alignItems: 'start' }}>
                    {/* ── Column 1: System Access & Role Assignment ── */}
                    <div>
                        <SystemAccessConfigCard
                            targetSystems={form.targetSystems || []}
                            onChangeTargetSystems={next => {
                                setForm(prev => ({ ...prev, targetSystems: next, targetSystem: next.join(',') }));
                                setDirty(true);
                                if (errors.targetSystems) setErrors(prev => ({ ...prev, targetSystems: undefined }));
                            }}
                            departmentId={form.departmentId}
                            jobPositionId={form.jobPositionId}
                            role={form.role}
                            onChangeDepartmentId={deptId => {
                                setForm(prev => {
                                    const currentPos = jobPositions.find(p => {
                                        const pId = p.jobPositionId ?? p.id;
                                        return pId && prev.jobPositionId && String(pId).toLowerCase() === String(prev.jobPositionId).toLowerCase();
                                    });
                                    const posMatchesDept = currentPos && deptId && String(currentPos.departmentId).toLowerCase() === String(deptId).toLowerCase();
                                    const nextPosId = posMatchesDept ? prev.jobPositionId : '';
                                    let nextRole = prev.role;
                                    if (!posMatchesDept) {
                                        const deptPositions = jobPositions.filter(p => p.departmentId && String(p.departmentId).toLowerCase() === String(deptId).toLowerCase());
                                        const deptRoles = Array.from(new Set(deptPositions.flatMap(p => getRolesForPosition(p.name, availableRoles))));
                                        if (deptRoles.length > 0 && (!prev.role || !deptRoles.includes(prev.role))) {
                                            nextRole = deptRoles[0];
                                        }
                                    }
                                    return {
                                        ...prev,
                                        departmentId: deptId,
                                        jobPositionId: nextPosId,
                                        role: nextRole,
                                    };
                                });
                                setDirty(true);
                                if (errors.departmentId) setErrors(prev => ({ ...prev, departmentId: undefined }));
                            }}
                            onChangeJobPositionId={posId => {
                                const pos = jobPositions.find(p => {
                                    const pId = p.jobPositionId ?? p.id;
                                    return pId && posId && String(pId).toLowerCase() === String(posId).toLowerCase();
                                });
                                const allowedRoles = getRolesForPosition(pos?.name, availableRoles);
                                const autoFomsRole = getFomsRoleForPosition(pos?.name);
                                const autoDmsRole = getDmsRoleForPosition(pos?.name);
                                setForm(prev => {
                                    const resolvedRole = allowedRoles.includes(prev.role) && prev.role ? prev.role : (allowedRoles[0] || '');
                                    const resolvedDept = prev.departmentId || pos?.departmentId || '';
                                    return {
                                        ...prev,
                                        jobPositionId: posId,
                                        role: resolvedRole,
                                        departmentId: resolvedDept,
                                        fomsRole: autoFomsRole || prev.fomsRole,
                                        dmsRole: autoDmsRole || prev.dmsRole,
                                    };
                                });
                                setDirty(true);
                                if (errors.jobPositionId) setErrors(prev => ({ ...prev, jobPositionId: undefined }));
                                if (errors.role) setErrors(prev => ({ ...prev, role: undefined }));
                                if (errors.fomsRole) setErrors(prev => ({ ...prev, fomsRole: undefined }));
                                if (errors.dmsRole) setErrors(prev => ({ ...prev, dmsRole: undefined }));
                            }}
                            onChangeRole={r => {
                                setForm(prev => ({ ...prev, role: r }));
                                setDirty(true);
                                if (errors.role) setErrors(prev => ({ ...prev, role: undefined }));
                            }}
                            departments={departments}
                            jobPositions={jobPositions}
                            availableRoles={availableRoles}
                            loadingOrg={loadingOrg}
                            dmsRole={form.dmsRole}
                            dmsAreas={form.dmsAreas}
                            onChangeDmsRole={r => {
                                setForm(prev => ({ ...prev, dmsRole: r }));
                                setDirty(true);
                                if (errors.dmsRole) setErrors(prev => ({ ...prev, dmsRole: undefined }));
                            }}
                            onChangeDmsAreas={areas => {
                                setForm(prev => ({ ...prev, dmsAreas: areas }));
                                setDirty(true);
                                if (errors.dmsAreas) setErrors(prev => ({ ...prev, dmsAreas: undefined }));
                            }}
                            fomsRole={form.fomsRole}
                            onChangeFomsRole={r => {
                                setForm(prev => ({ ...prev, fomsRole: r }));
                                setDirty(true);
                                if (errors.fomsRole) setErrors(prev => ({ ...prev, fomsRole: undefined }));
                            }}
                            errors={errors}
                            isCollapsed={false}
                            onToggleCollapse={() => setSystemAccessCollapsed(prev => !prev)}
                        />
                    </div>

                    {/* ── Column 2: General Profile & Employment Info ── */}
                    <div className="fm-section" style={{ margin: 0, padding: 16, borderRadius: 12, border: '1px solid var(--border, #E2E8F0)', background: 'var(--s1, #F7F9FF)' }}>
                        <h5 className="fm-section-title">General Employee Profile & Employment Details</h5>
                        <div className="fm-field-grid">
                            {/* Employee Number */}
                            <div className="fm-field">
                                <label className="fm-label" htmlFor="emp-prefix">
                                    Employee ID <span style={{ color: 'var(--status-failed)' }}>*</span>
                                </label>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                    <input
                                        id="emp-prefix"
                                        type="text"
                                        aria-label="Employee ID prefix"
                                        value={empPrefix}
                                        onChange={e => handlePrefixChange(e.target.value)}
                                        placeholder="EMP"
                                        autoCapitalize="characters"
                                        autoComplete="off"
                                        spellCheck={false}
                                        pattern="[A-Z]{3}"
                                        title="3 letters (A–Z)"
                                        className="fm-input"
                                        style={{
                                            ...inputStyle(isEmpPrefixValid ? undefined : 'invalid'),
                                            width: 72,
                                            flex: '0 0 72px',
                                            textAlign: 'center',
                                            textTransform: 'uppercase',
                                            fontWeight: 600,
                                            letterSpacing: 1,
                                        }}
                                    />
                                    <span aria-hidden="true" style={{ fontWeight: 600, color: 'var(--text-secondary)' }}>-</span>
                                    <div style={{ position: 'relative', flex: 1 }}>
                                        <input
                                            id="emp-number"
                                            type="text"
                                            aria-label="Auto-assigned employee number"
                                            value={empNumLoading || !form.employeeNumber ? '' : form.employeeNumber.slice(empPrefix.length + 1)}
                                            readOnly
                                            tabIndex={-1}
                                            placeholder={empNumLoading ? 'Generating…' : '—'}
                                            className="fm-input"
                                            style={{
                                                background: 'var(--bg-input)',
                                                color: empNumLoading ? 'var(--text-secondary)' : 'var(--text-primary)',
                                                cursor: 'not-allowed',
                                                paddingRight: 36,
                                                border: empNumError ? '1px solid var(--status-failed)' : '1px solid var(--border)'
                                            }}
                                        />
                                        <span style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', display: 'flex', alignItems: 'center', color: empNumLoading ? 'var(--text-secondary)' : 'var(--status-active)' }}>
                                            {empNumLoading ? <Loader2 size={13} className="fm-spin" /> : form.employeeNumber ? <CheckCircle2 size={13} /> : null}
                                        </span>
                                    </div>
                                </div>
                                <div role="group" aria-label="Suggested prefixes" style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
                                    {EMPLOYEE_ID_PREFIX_SUGGESTIONS.map(p => (
                                        <button
                                            key={p}
                                            type="button"
                                            onClick={() => handlePrefixChange(p)}
                                            aria-pressed={empPrefix === p}
                                            style={{
                                                fontSize: 10,
                                                fontWeight: 600,
                                                padding: '2px 8px',
                                                borderRadius: 999,
                                                cursor: 'pointer',
                                                border: `1px solid ${empPrefix === p ? 'var(--primary)' : 'var(--border)'}`,
                                                background: empPrefix === p ? 'var(--status-new-bg)' : 'transparent',
                                                color: empPrefix === p ? 'var(--primary)' : 'var(--text-secondary)',
                                            }}
                                        >
                                            {p}
                                        </button>
                                    ))}
                                </div>
                                {!isEmpPrefixValid ? (
                                    <FieldErr msg="Enter a 3-letter prefix (A–Z)." />
                                ) : empNumError ? (
                                    <span className="field-error" style={{ display: 'flex', alignItems: 'center', gap: 4, color: 'var(--status-failed)', fontSize: 11, marginTop: 4 }}>
                                        <AlertCircle size={12} /> {empNumError}
                                        <button
                                            type="button"
                                            onClick={() => setEmpNumRetry(n => n + 1)}
                                            style={{ background: 'none', border: 'none', padding: 0, color: 'var(--primary)', fontSize: 11, fontWeight: 600, cursor: 'pointer', textDecoration: 'underline' }}
                                        >
                                            Retry
                                        </button>
                                    </span>
                                ) : !empNumLoading && form.employeeNumber && (
                                    <span style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 4, display: 'block' }}>
                                        Will be registered as <strong>{form.employeeNumber}</strong>. The number is assigned automatically.
                                    </span>
                                )}
                            </div>

                            {/* First Name */}
                            <div className="fm-field">
                                <label className="fm-label" htmlFor="emp-fname">
                                    First Name <span style={{ color: 'var(--status-failed)' }}>*</span>
                                </label>
                                <input id="emp-fname" type="text" placeholder="e.g. Juan"
                                    value={form.firstName} onChange={handleChange('firstName')}
                                    className="fm-input" style={inputStyle(errors.firstName)} maxLength={50} />
                                <FieldErr msg={errors.firstName} />
                            </div>
                            {/* Middle Name */}
                            <div className="fm-field">
                                <label className="fm-label" htmlFor="emp-mname">
                                    Middle Name <span style={{ fontSize: 10, color: '#94a3b8', fontWeight: 400 }}>(optional)</span>
                                </label>
                                <input id="emp-mname" type="text" placeholder="e.g. Santos"
                                    value={form.middleName} onChange={handleChange('middleName')}
                                    className="fm-input" style={inputStyle(errors.middleName)} maxLength={50} />
                                <FieldErr msg={errors.middleName} />
                            </div>
                            {/* Last Name */}
                            <div className="fm-field">
                                <label className="fm-label" htmlFor="emp-lname">
                                    Last Name <span style={{ color: 'var(--status-failed)' }}>*</span>
                                </label>
                                <input id="emp-lname" type="text" placeholder="e.g. Dela Cruz"
                                    value={form.lastName} onChange={handleChange('lastName')}
                                    className="fm-input" style={inputStyle(errors.lastName)} maxLength={50} />
                                <FieldErr msg={errors.lastName} />
                            </div>
                            {/* Suffix */}
                            <div className="fm-field">
                                <label className="fm-label" htmlFor="emp-suffix">
                                    Suffix <span style={{ fontSize: 10, color: '#94a3b8', fontWeight: 400 }}>(optional)</span>
                                </label>
                                <input id="emp-suffix" type="text" placeholder="e.g. Jr., III"
                                    value={form.suffix} onChange={handleChange('suffix')}
                                    className="fm-input" style={inputStyle(errors.suffix)} maxLength={10} />
                                <FieldErr msg={errors.suffix} />
                            </div>
                            {/* Email Address */}
                            <div className="fm-field">
                                <label className="fm-label" htmlFor="emp-email">
                                    Email Address <span style={{ color: 'var(--status-failed)' }}>*</span>
                                </label>
                                <input
                                    id="emp-email"
                                    type="email"
                                    placeholder="e.g. name@company.com"
                                    value={form.email}
                                    onChange={handleChange('email')}
                                    onBlur={() => {
                                        const corrected = autoCorrectEmail(form.email);
                                        if (corrected.wasCorrected) {
                                            setForm(prev => ({ ...prev, email: corrected.email }));
                                            setErrors(prev => ({ ...prev, email: undefined }));
                                        }
                                    }}
                                    className="fm-input"
                                    style={inputStyle(errors.email)}
                                    maxLength={100}
                                    autoComplete="off"
                                />
                                <FieldErr msg={errors.email} />
                            </div>
                            {/* Contact Number */}
                            <div className="fm-field">
                                <label className="fm-label" htmlFor="emp-contact">
                                    Contact Number <span style={{ color: 'var(--status-failed)' }}>*</span>
                                </label>
                                <input id="emp-contact" type="text" placeholder="e.g. 09171234567"
                                    value={form.contactNumber} onChange={handleChange('contactNumber')}
                                    className="fm-input" style={inputStyle(errors.contactNumber)} maxLength={11} />
                                <FieldErr msg={errors.contactNumber} />
                            </div>

                            {/* Employment Status */}
                            <div className="fm-field">
                                <label className="fm-label" htmlFor="emp-status">
                                    Employment Status <span style={{ color: 'var(--status-failed)' }}>*</span>
                                </label>
                                <select
                                    id="emp-status"
                                    value={form.employmentStatus}
                                    onChange={handleChange('employmentStatus')}
                                    className="fm-select"
                                    style={inputStyle(errors.employmentStatus)}
                                >
                                    <option value="">Select status</option>
                                    <option value="Regular">Regular</option>
                                    <option value="Probationary">Probationary</option>
                                    <option value="Contractual">Contractual</option>
                                </select>
                                <FieldErr msg={errors.employmentStatus} />
                            </div>

                            {/* Hire Date */}
                            <div className="fm-field">
                                <label className="fm-label" htmlFor="emp-hire-date">
                                    Hire Date <span style={{ color: 'var(--status-failed)' }}>*</span>
                                </label>
                                <input
                                    id="emp-hire-date"
                                    type="date"
                                    value={form.hireDate}
                                    onChange={handleChange('hireDate')}
                                    className="fm-input"
                                    style={inputStyle(errors.hireDate)}
                                />
                                <FieldErr msg={errors.hireDate} />
                            </div>
                        </div>
                    </div>
                </div>

            </FormModal>

            {/* ── Discard Registration Confirmation Modal ── */}
            <ConfirmationModal
                isOpen={showDiscardConfirm}
                variant="warning"
                title="Discard Employee Registration?"
                description="You have entered information in this registration form. If you close now, all unsaved details will be lost."
                notice="Unsaved form data will not be saved."
                confirmLabel="Discard"
                cancelLabel="Keep Editing"
                onConfirm={() => {
                    setShowDiscardConfirm(false);
                    setDirty(false);
                    onClose();
                }}
                onCancel={() => setShowDiscardConfirm(false)}
            />

            {/* ── Registration Confirmation ── */}
            <FormModal isOpen={showRegisterConfirm} onClose={() => setShowRegisterConfirm(false)}
                title="Confirm Employee Registration"
                subtitle="Review the details before creating this account."
                size="md"
                footer={
                    <>
                        <button className="btn" onClick={() => setShowRegisterConfirm(false)} disabled={gateLoading}>Cancel</button>
                        <button
                            type="button"
                            className="btn btn-teal"
                            onClick={handleConfirmRegister}
                            disabled={gateLoading || !gatePassword}
                            style={{
                                background: 'var(--teal, #00A99D)',
                                borderColor: 'var(--teal, #00A99D)',
                                color: '#ffffff',
                                cursor: (gateLoading || !gatePassword) ? 'not-allowed' : 'pointer',
                                opacity: (gateLoading || !gatePassword) ? 0.6 : 1,
                            }}
                        >
                            {gateLoading ? <><Loader2 size={13} className="fm-spin" /> Verifying…</> : <><Shield size={13} /> Register Employee</>}
                        </button>
                    </>
                }
            >
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '4px 0' }}>
                    <div style={{ background: 'var(--bg-input)', borderRadius: 10, border: '1px solid var(--border)', padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                        {[
                            { label: 'Employee ID', value: form.employeeNumber },
                            { label: 'Name', value: [form.firstName, form.middleName, form.lastName, form.suffix].filter(Boolean).join(' ') },
                            { label: 'Email', value: form.email },
                            { label: 'Contact', value: form.contactNumber },
                            { label: 'Authorized Systems', value: form.targetSystems?.join(', ') || form.targetSystem },
                            ...(form.targetSystems?.includes('STARS') ? [
                                { label: 'STARS Department', value: departments.find(d => (d.departmentId ?? d.id) === form.departmentId)?.name || form.departmentId },
                                { label: 'STARS Position', value: jobPositions.find(p => (p.jobPositionId ?? p.id) === form.jobPositionId)?.name || form.jobPositionId },
                                { label: 'STARS Role', value: form.role },
                            ] : []),
                            ...(form.targetSystems?.includes('DMS') ? [
                                { label: 'DMS Role', value: form.dmsRole || 'Encoder' },
                                { label: 'DMS Hubs', value: form.dmsAreas?.join(', ') || 'Manila' },
                            ] : []),
                            ...(form.targetSystems?.includes('FOMS') ? [
                                { label: 'FOMS Role', value: form.fomsRole || 'Accountant' },
                            ] : []),
                            { label: 'Employment Status', value: form.employmentStatus },
                            { label: 'Hire Date', value: fmtDate(form.hireDate) },
                        ].map(item => (
                            <div key={item.label} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                                <span style={{ color: 'var(--text-secondary)', fontWeight: 500 }}>{item.label}</span>
                                <span style={{ color: 'var(--text-primary)', fontWeight: 600 }}>{item.value || '—'}</span>
                            </div>
                        ))}
                    </div>
                    <div style={{ position: 'relative', marginTop: 8 }}>
                        <input
                            id="gate-pw-input"
                            type={showGatePassword ? 'text' : 'password'}
                            placeholder="Enter your password to confirm"
                            value={gatePassword}
                            onChange={e => { setGatePassword(e.target.value); setGateError(''); }}
                            onKeyDown={e => { if (e.key === 'Enter') handleConfirmRegister(); }}
                            style={{
                                width: '100%',
                                padding: '10px 38px 10px 12px',
                                borderRadius: 8,
                                border: `1.5px solid ${gateError ? '#dc2626' : '#e2e8f0'}`,
                                fontSize: 13,
                                outline: 'none',
                                boxSizing: 'border-box'
                            }}
                            autoFocus
                        />
                        <button
                            type="button"
                            onClick={() => setShowGatePassword(prev => !prev)}
                            style={{
                                position: 'absolute',
                                right: 10,
                                top: '50%',
                                transform: 'translateY(-50%)',
                                background: 'none',
                                border: 'none',
                                cursor: 'pointer',
                                padding: 4,
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                color: 'var(--text-secondary, #64748b)'
                            }}
                            aria-label={showGatePassword ? 'Hide password' : 'Show password'}
                        >
                            {showGatePassword ? <EyeOff size={16} /> : <Eye size={16} />}
                        </button>
                    </div>
                    {gateError && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#dc2626' }}>
                            <AlertCircle size={12} />{gateError}
                        </div>
                    )}
                </div>
            </FormModal>

            {/* ── Success Screen ── */}
            <FormModal isOpen={!!successData} onClose={() => { setSuccessData(null); onClose(); }} size="md"
                title="Employee Created Successfully"
                subtitle="The new employee account has been created and is pending email verification."
            >
                {successData && (
                    <>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 12, background: 'rgba(5, 150, 105, 0.08)', border: '1px solid rgba(5, 150, 105, 0.25)', borderRadius: 10, padding: '12px 16px', marginBottom: 18 }}>
                            <CheckCircle2 size={24} style={{ flexShrink: 0 }} color="#059669" />
                            <div>
                                <div style={{ fontWeight: 700, color: 'var(--text-primary)', fontSize: 13.5 }}>Account Creation Complete</div>
                                <span style={{ color: 'var(--text-secondary)', fontSize: 12, lineHeight: 1.4 }}>
                                    A verification link has been sent to <strong>{form.email.trim()}</strong>. Login credentials will be dispatched automatically once the employee verifies their email.
                                </span>
                            </div>
                        </div>

                        <div style={{ background: 'var(--bg-input, #f8fafc)', borderRadius: 10, border: '1px solid var(--border, #e2e8f0)', padding: '14px 18px', marginBottom: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
                            {[
                                { label: 'Employee ID', value: successData.employeeNumber },
                                { label: 'Employee Name', value: [form.firstName, form.middleName, form.lastName, form.suffix].filter(Boolean).join(' ') || '—' },
                                { label: 'Email Address', value: form.email.trim() },
                                { label: 'Contact Number', value: form.contactNumber.trim() || '—' },
                                { label: 'Authorized Systems', value: form.targetSystems?.join(', ') || form.targetSystem },
                                ...(form.targetSystems?.includes('STARS') ? [
                                    { label: 'STARS Department', value: departments.find(d => (d.departmentId ?? d.id) === form.departmentId)?.name || form.departmentId },
                                    { label: 'STARS Position', value: jobPositions.find(p => (p.jobPositionId ?? p.id) === form.jobPositionId)?.name || form.jobPositionId },
                                    { label: 'STARS Role', value: form.role },
                                ] : []),
                                ...(form.targetSystems?.includes('DMS') ? [
                                    { label: 'DMS Role', value: form.dmsRole || 'Courier' },
                                    { label: 'DMS Hubs', value: form.dmsAreas?.join(', ') || 'Manila' },
                                ] : []),
                                ...(form.targetSystems?.includes('FOMS') ? [
                                    { label: 'FOMS Role', value: form.fomsRole || 'Accountant' },
                                ] : []),
                                { label: 'Employment Status', value: form.employmentStatus },
                                { label: 'Hire Date', value: fmtDate(form.hireDate) },
                            ].map(({ label, value }, i, arr) => (
                                <div key={label}>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                                        <span style={{ color: 'var(--text-secondary)' }}>{label}</span>
                                        <strong style={{ textAlign: 'right', maxWidth: 280, wordBreak: 'break-word', color: 'var(--text-primary)' }}>{value || '—'}</strong>
                                    </div>
                                    {i < arr.length - 1 && <div style={{ height: 1, background: 'var(--border, #e2e8f0)', marginTop: 8 }} />}
                                </div>
                            ))}
                        </div>

                        <button
                            type="button"
                            className="btn btn-primary"
                            style={{ width: '100%', padding: '11px 0', fontSize: 13.5, fontWeight: 600 }}
                            onClick={() => { setSuccessData(null); onClose(); }}
                        >
                            Done
                        </button>
                    </>
                )}
            </FormModal>
        </div>
    );
}

// ─── Employee Details Modal ───────────────────────────────────────────────────

interface EmployeeDetailModalProps {
    employee: RecentEmployee;
    onClose: () => void;
    onUpdated: (updated: RecentEmployee) => void;
    initialEditMode?: boolean;
    rolesList?: string[];
}

function EmployeeDetailModal({ employee, onClose, onUpdated, initialEditMode = false, rolesList = SYSTEM_ROLES }: EmployeeDetailModalProps) {
    const parseSystems = (systemsStr?: string, systemsArr?: string[]): string[] => {
        if (systemsArr && systemsArr.length > 0) return systemsArr;
        if (!systemsStr) return ['STARS'];
        const parts = systemsStr.split(',').map(s => s.trim().toUpperCase()).filter(Boolean);
        return parts.length > 0 ? parts : ['STARS'];
    };

    const initialSystems = parseSystems(employee.allowedSystems, employee.targetSystems);

    const [isEditing, setIsEditing] = useState(initialEditMode);
    const [form, setForm] = useState({
        firstName: employee.firstName ?? '',
        middleName: employee.middleName ?? '',
        lastName: employee.lastName ?? '',
        suffix: employee.suffix ?? '',
        contactNumber: employee.contactNumber,
        role: toDisplayRole(employee.role),
        accountStatus: employee.accountStatus,
        email: employee.email ?? '',
        targetSystems: initialSystems,
        departmentId: employee.departmentId ?? '',
        jobPositionId: employee.jobPositionId ?? '',
        dmsRole: employee.dmsRole || 'Encoder',
        dmsAreas: employee.dmsAreas && employee.dmsAreas.length > 0 ? employee.dmsAreas : ['Manila'],
        fomsRole: employee.fomsRole || 'Accountant',
    });

    const [departments, setDepartments] = useState<DepartmentOption[]>([]);
    const [jobPositions, setJobPositions] = useState<JobPositionOption[]>([]);
    const [availableRoles, setAvailableRoles] = useState<string[]>(['Manager', 'Coordinator', 'Dispatcher', 'Encoder', 'Courier', 'Accountant']);
    const [loadingOrg, setLoadingOrg] = useState(true);
    const [isSystemCardCollapsed, setIsSystemCardCollapsed] = useState(false);
    const [errors, setErrors] = useState<Record<string, string | undefined>>({});

    const initialFormRef = useRef<typeof form | null>(
        initialEditMode ? { ...form } : null
    );

    const [submitting, setSubmitting] = useState(false);
    const [apiError, setApiError] = useState('');
    const [confirmModal, setConfirmModal] = useState<ConfirmModalState>(CONFIRM_CLOSED);
    const { success, error } = useToast();
    const displayName = getEmployeeDisplayName(employee);

    // Two-stage confirmation states
    const [reviewModalOpen, setReviewModalOpen] = useState(false);
    const [gateModalOpen, setGateModalOpen] = useState(false);

    const [initialSnapshot, setInitialSnapshot] = useState({
        firstName: employee.firstName ?? '',
        middleName: employee.middleName ?? '',
        lastName: employee.lastName ?? '',
        suffix: employee.suffix ?? '',
        contactNumber: employee.contactNumber,
        role: toDisplayRole(employee.role),
        accountStatus: employee.accountStatus,
        email: employee.email ?? '',
        targetSystems: initialSystems,
        departmentId: employee.departmentId ?? '',
        jobPositionId: employee.jobPositionId ?? '',
        dmsRole: employee.dmsRole || 'Encoder',
        dmsAreas: employee.dmsAreas && employee.dmsAreas.length > 0 ? employee.dmsAreas : ['Manila'],
        fomsRole: employee.fomsRole || 'Accountant',
    });

    const isDirty = isEditing && initialFormRef.current !== null &&
        JSON.stringify(form) !== JSON.stringify(initialFormRef.current);

    useEffect(() => {
        let isMounted = true;
        const loadOrgAndDetails = async () => {
            setLoadingOrg(true);
            try {
                const [uRes, dRes, pRes, rRes] = await Promise.all([
                    api.get(`/api/User/employee-number/${encodeURIComponent(employee.employeeNumber)}`),
                    api.get('/api/Department'),
                    api.get('/api/job-positions?pageSize=100'),
                    api.get('/api/Role'),
                ]);

                if (!isMounted) return;

                const deptsData = dRes.data;
                const posData = pRes.data;
                const rolesData = rRes.data;

                const rawDepts = Array.isArray(deptsData) ? deptsData : (deptsData.data?.items ?? (Array.isArray(deptsData.data) ? deptsData.data : deptsData.$values ?? []));
                const rawPos = Array.isArray(posData) ? posData : (posData.data?.items ?? (Array.isArray(posData.data) ? posData.data : posData.$values ?? []));
                const rawRoles = Array.isArray(rolesData) ? rolesData : (rolesData.data?.items ?? (Array.isArray(rolesData.data) ? rolesData.data : rolesData.$values ?? []));

                const parsedDepts: DepartmentOption[] = rawDepts.map((d: any) => ({
                    departmentId: d.id ?? d.departmentId ?? d.DepartmentId,
                    name: d.name ?? d.Name,
                }));
                const parsedPos: JobPositionOption[] = rawPos.map((p: any) => ({
                    jobPositionId: p.id ?? p.jobPositionId ?? p.JobPositionId,
                    name: p.name ?? p.Name,
                    departmentId: p.departmentId ?? p.DepartmentId,
                }));
                const parsedRoles: string[] = rawRoles.map((r: any) => {
                    if (typeof r === 'string') return r;
                    const name = r.displayName ?? r.DisplayName ?? r.name ?? r.Name;
                    if (name) return name === 'Courier/Driver' ? 'Courier' : name;
                    if (typeof r.role === 'number') return toDisplayRole(r.role);
                    return null;
                }).filter(Boolean);

                setDepartments(parsedDepts);
                setJobPositions(parsedPos);
                if (parsedRoles.length > 0) setAvailableRoles(parsedRoles);

                const uData = uRes.data?.data ?? uRes.data;
                if (uData) {
                    const loadedSystems = parseSystems(uData.allowedSystems, uData.targetSystems);
                    const dmsAreasList = Array.isArray(uData.dmsAreas)
                        ? uData.dmsAreas
                        : (uData.dmsAreas ? uData.dmsAreas.split(',').map((s: string) => s.trim()) : ['Manila']);

                    const loadedForm = {
                        firstName: uData.firstName ?? employee.firstName ?? '',
                        middleName: uData.middleName ?? employee.middleName ?? '',
                        lastName: uData.lastName ?? employee.lastName ?? '',
                        suffix: uData.suffix ?? employee.suffix ?? '',
                        contactNumber: uData.contactNumber ?? employee.contactNumber ?? '',
                        role: toDisplayRole(uData.role) || toDisplayRole(employee.role),
                        accountStatus: uData.accountStatus ?? (uData.isDeactivated ? 'Deactivated' : (uData.isActive ? 'Active' : 'Inactive')),
                        email: uData.email ?? employee.email ?? '',
                        targetSystems: loadedSystems,
                        departmentId: uData.departmentId ?? employee.departmentId ?? '',
                        jobPositionId: uData.jobPositionId ?? employee.jobPositionId ?? '',
                        dmsRole: uData.dmsRole || employee.dmsRole || 'Encoder',
                        dmsAreas: dmsAreasList.length > 0 ? dmsAreasList : ['Manila'],
                        fomsRole: uData.fomsRole || employee.fomsRole || 'Accountant',
                    };

                    setForm(loadedForm);
                    setInitialSnapshot(loadedForm);
                    if (initialEditMode) {
                        initialFormRef.current = { ...loadedForm };
                    }
                }
            } catch (err) {
                console.error('Error fetching employee full profile / org info:', err);
            } finally {
                if (isMounted) setLoadingOrg(false);
            }
        };

        loadOrgAndDetails();
        return () => { isMounted = false; };
    }, [employee.employeeNumber, initialEditMode]);

    const enterEditMode = () => {
        initialFormRef.current = { ...form };
        setIsEditing(true);
    };

    const handleCloseModal = () => {
        onClose();
    };

    const handleCancelEdit = () => {
        if (isDirty) {
            setConfirmModal({
                isOpen: true,
                variant: 'warning',
                title: 'Discard unsaved changes?',
                description: (
                    <>
                        You have unsaved changes to <strong>{displayName}</strong>'s profile.
                        Cancelling now will discard all modifications.
                    </>
                ),
                confirmLabel: 'Discard changes',
                onConfirm: async () => {
                    if (initialFormRef.current) setForm({ ...initialFormRef.current });
                    initialFormRef.current = null;
                    setIsEditing(false);
                    setApiError('');
                    setConfirmModal(CONFIRM_CLOSED);
                },
            });
        } else {
            initialFormRef.current = null;
            setIsEditing(false);
            setApiError('');
        }
    };

    const validateEditField = (key: keyof typeof form, value: string): string | undefined => {
        const v = value.trim();
        switch (key) {
            case 'firstName':
                if (!v) return 'First name is required.';
                if (!/^[\p{L}\s\-']+$/u.test(v)) return 'Letters and spaces only.';
                if (v.length > 50) return 'Max 50 characters.';
                return undefined;
            case 'middleName':
                if (v && !/^[\p{L}\s\-']+$/u.test(v)) return 'Letters and spaces only.';
                if (v.length > 50) return 'Max 50 characters.';
                return undefined;
            case 'lastName':
                if (!v) return 'Last name is required.';
                if (!/^[\p{L}\s\-']+$/u.test(v)) return 'Letters and spaces only.';
                if (v.length > 50) return 'Max 50 characters.';
                return undefined;
            case 'contactNumber':
                if (!v) return 'Contact number is required.';
                if (!/^09\d{9}$/.test(v)) return 'Enter a valid PH mobile number (09123456789).';
                return undefined;
            default:
                return undefined;
        }
    };

    const handleChange = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
        const value = e.target.value;
        setForm(prev => ({ ...prev, [key]: value }));
        setApiError('');
        const fieldErr = validateEditField(key, value);
        setErrors(prev => ({ ...prev, [key]: fieldErr }));
    };

    const doSave = async () => {
        setSubmitting(true);
        setApiError('');
        try {
            let userId = employee.id;
            if (!userId) {
                const lookupRes = await api.get(`/api/User/employee-number/${encodeURIComponent(employee.employeeNumber)}`);
                const lookupData = lookupRes.data;
                userId = lookupData?.data?.id ?? lookupData?.id;
            }
            if (!userId) throw new Error('Employee not found.');

            const statusChanged = form.accountStatus !== employee.accountStatus;
            if (statusChanged && form.accountStatus === 'Active') {
                await api.patch(`/api/User/${userId}/activate`);
            }

            const cleanMail = cleanEmail(form.email);
            const isStars = form.targetSystems.includes('STARS');
            const isDms = form.targetSystems.includes('DMS');
            const isFoms = form.targetSystems.includes('FOMS');

            const payload: any = {
                firstName: form.firstName.trim(),
                middleName: form.middleName.trim(),
                lastName: form.lastName.trim(),
                suffix: form.suffix.trim(),
                contactNumber: form.contactNumber,
                email: cleanMail,
                allowedSystems: form.targetSystems.join(','),
                targetSystems: form.targetSystems,
                role: isStars ? toBackendRole(form.role) : undefined,
                departmentId: isStars && form.departmentId ? form.departmentId : undefined,
                jobPositionId: isStars && form.jobPositionId ? form.jobPositionId : undefined,
                dmsRole: isDms ? (form.dmsRole || 'Encoder') : undefined,
                dmsAreas: isDms ? (form.dmsAreas || ['Manila']) : undefined,
                fomsRole: isFoms ? (form.fomsRole || 'Accountant') : undefined,
            };

            const updateRes = await api.put(`/api/User/${userId}`, payload);
            // Server is the source of truth: email stays on the verified address while a change is pending
            const saved = updateRes?.data?.data;
            const savedEmail = saved ? {
                email: saved.email ?? employee.email,
                isEmailVerified: saved.isEmailVerified ?? employee.isEmailVerified,
                pendingEmail: saved.pendingEmail ?? null,
                pendingEmailRequestedAt: saved.pendingEmailRequestedAt ?? null,
            } : { email: cleanMail };
            const emailNotice = emailChangeNotice(saved, employee);

            if (statusChanged && form.accountStatus !== 'Active') {
                await api.patch(`/api/User/${userId}/deactivate`);
            }

            const deptObj = departments.find(d => (d.departmentId ?? d.id) === form.departmentId);
            const posObj = jobPositions.find(p => (p.jobPositionId ?? p.id) === form.jobPositionId);
            const editDisplayName = buildDisplayName(form.firstName, form.middleName, form.lastName, form.suffix);

            onUpdated({
                ...employee,
                firstName: form.firstName.trim(),
                middleName: form.middleName.trim(),
                lastName: form.lastName.trim(),
                suffix: form.suffix.trim(),
                employeeName: editDisplayName,
                contactNumber: form.contactNumber,
                role: String(isStars ? toBackendRole(form.role) : employee.role),
                accountStatus: form.accountStatus,
                ...savedEmail,
                departmentName: deptObj?.name || employee.departmentName,
                departmentId: form.departmentId,
                jobPositionId: form.jobPositionId,
                jobPositionName: posObj?.name,
                allowedSystems: form.targetSystems.join(','),
                targetSystems: form.targetSystems,
                dmsRole: form.dmsRole,
                dmsAreas: form.dmsAreas,
                fomsRole: form.fomsRole,
            });

            initialFormRef.current = null;
            setIsEditing(false);
            success(emailNotice ?? 'Employee and system access updated successfully!');
            onClose();
        } catch (err: any) {
            const msg = err.response?.data?.message || err.response?.data?.Message || err.message || 'Something went wrong. Please try again.';
            error(msg);
            setApiError(msg);
        } finally {
            setSubmitting(false);
            setReviewModalOpen(false);
            setGateModalOpen(false);
        }
    };

    const handleStartSave = (e?: React.FormEvent) => {
        if (e) e.preventDefault();
        const errs: Record<string, string | undefined> = {};
        const firstErr = validateEditField('firstName', form.firstName);
        if (firstErr) errs.firstName = firstErr;
        const middleErr = validateEditField('middleName', form.middleName);
        if (middleErr) errs.middleName = middleErr;
        const lastErr = validateEditField('lastName', form.lastName);
        if (lastErr) errs.lastName = lastErr;
        const contactErr = validateEditField('contactNumber', form.contactNumber);
        if (contactErr) errs.contactNumber = contactErr;
        if (!form.targetSystems || form.targetSystems.length === 0) {
            errs.targetSystems = 'Please select at least one operational system.';
        }
        if (form.targetSystems.includes('STARS')) {
            if (!form.departmentId) errs.departmentId = 'Please select a department.';
            if (!form.jobPositionId) errs.jobPositionId = 'Please select a position.';
            if (!form.role) errs.role = 'Please select a STARS role.';
        }
        if (form.targetSystems.includes('DMS')) {
            if (!form.dmsRole) errs.dmsRole = 'Please select a DMS role.';
        }
        if (form.targetSystems.includes('FOMS')) {
            if (!form.fomsRole) errs.fomsRole = 'Please select a FOMS role.';
        }

        if (Object.keys(errs).length > 0) {
            setErrors(errs);
            if (errs.targetSystems || errs.departmentId || errs.jobPositionId || errs.role || errs.dmsRole || errs.fomsRole) {
                setIsSystemCardCollapsed(false);
            }
            return;
        }

        setErrors({});
        setApiError('');
        setReviewModalOpen(true);
    };

    const handleArchive = () => {
        setConfirmModal({
            isOpen: true,
            variant: 'warning',
            title: 'Archive employee account?',
            description: (
                <>
                    Are you sure you want to archive <strong>{displayName}</strong>? The account will be moved to an archived read-only state.
                </>
            ),
            notice: 'Historical leave records, tasks, and activity logs for this employee will be preserved in a read-only state.',
            confirmLabel: 'Archive employee',
            onConfirm: async () => {
                setSubmitting(true);
                setApiError('');
                try {
                    const lookupRes = await api.get(`/api/User/employee-number/${encodeURIComponent(employee.employeeNumber)}`);
                    const lookupData = lookupRes.data;
                    const userId = lookupData?.data?.id ?? lookupData?.id;
                    if (!userId) throw new Error('Employee not found.');
                    await api.patch(`/api/User/${userId}/deactivate`);
                    success(`${displayName} has been archived.`);
                    onUpdated({ ...employee, accountStatus: 'Archived', isActive: false, isDeactivated: true });
                    onClose();
                } catch (err: any) {
                    setApiError(err.response?.data?.message || err.response?.data?.Message || err.message || 'Something went wrong. Please try again.');
                } finally {
                    setSubmitting(false);
                    setConfirmModal(CONFIRM_CLOSED);
                }
            },
        });
    };

    const addedSystems = form.targetSystems.filter(s => !initialSnapshot.targetSystems.includes(s));
    const removedSystems = initialSnapshot.targetSystems.filter(s => !form.targetSystems.includes(s));
    const hasSystemRemovals = removedSystems.length > 0;
    const statusChanged = form.accountStatus !== initialSnapshot.accountStatus;

    const editDisplayName = buildDisplayName(form.firstName, form.middleName, form.lastName, form.suffix);
    const resolvedTitle = isEditing ? 'Edit employee' : 'Employee Details';
    const resolvedSubtitle = isEditing ? 'Update details for this employee record' : `Viewing profile of ${displayName}`;

    const infoCard = {
        avatarText: (isEditing ? editDisplayName : displayName) || '?',
        title: isEditing ? editDisplayName || '—' : displayName,
        subtitle: `Employee No. ${employee.employeeNumber}`,
        badgeText: form.accountStatus ?? 'Active',
        badgeStatus: form.accountStatus ?? 'Active'
    };

    return (
        <>
            <FormModal
                isOpen={true}
                onClose={handleCloseModal}
                title={resolvedTitle}
                subtitle={resolvedSubtitle}
                infoCard={infoCard}
                apiError={apiError}
                onSubmit={isEditing ? handleStartSave : undefined}
                isSubmitting={submitting}
                size="xl"
                confirmOnCancel={true}
                dirty={isDirty}
                footer={
                    isEditing ? (
                        <>
                            <button type="button" className="fm-btn fm-btn-cancel" onClick={handleCancelEdit} disabled={submitting}>Cancel</button>
                            <button type="submit" className="fm-btn fm-btn-primary" disabled={submitting}>
                                {submitting ? <><Loader2 size={13} className="fm-spin" /> Saving…</> : 'Save Changes'}
                            </button>
                        </>
                    ) : (
                        <>
                            {employee.accountStatus !== 'Archived' && (
                                <button type="button" className="fm-btn fm-btn-warning" onClick={handleArchive} disabled={submitting}>Archive</button>
                            )}
                            <button type="button" className="fm-btn fm-btn-primary" onClick={enterEditMode}>Edit</button>
                        </>
                    )
                }
            >
                <div className="mgr-modal-hierarchy">
                    {isEditing ? (
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: 18, alignItems: 'start' }}>
                            {/* ── Column 1: System Access ── */}
                            <div>
                                <SystemAccessConfigCard
                                    targetSystems={form.targetSystems}
                                    onChangeTargetSystems={next => {
                                        setForm(prev => ({ ...prev, targetSystems: next }));
                                        if (errors.targetSystems) setErrors(prev => ({ ...prev, targetSystems: undefined }));
                                    }}
                                    departmentId={form.departmentId}
                                    jobPositionId={form.jobPositionId}
                                    role={form.role}
                                    onChangeDepartmentId={deptId => {
                                        setForm(prev => {
                                            const currentPos = jobPositions.find(p => {
                                                const pId = p.jobPositionId ?? p.id;
                                                return pId && prev.jobPositionId && String(pId).toLowerCase() === String(prev.jobPositionId).toLowerCase();
                                            });
                                            const posMatchesDept = currentPos && deptId && String(currentPos.departmentId).toLowerCase() === String(deptId).toLowerCase();
                                            const nextPosId = posMatchesDept ? prev.jobPositionId : '';
                                            let nextRole = prev.role;
                                            if (!posMatchesDept) {
                                                const deptPositions = jobPositions.filter(p => p.departmentId && String(p.departmentId).toLowerCase() === String(deptId).toLowerCase());
                                                const deptRoles = Array.from(new Set(deptPositions.flatMap(p => getRolesForPosition(p.name, availableRoles))));
                                                if (deptRoles.length > 0 && (!prev.role || !deptRoles.includes(prev.role))) {
                                                    nextRole = deptRoles[0];
                                                }
                                            }
                                            return {
                                                ...prev,
                                                departmentId: deptId,
                                                jobPositionId: nextPosId,
                                                role: nextRole,
                                            };
                                        });
                                        if (errors.departmentId) setErrors(prev => ({ ...prev, departmentId: undefined }));
                                    }}
                                    onChangeJobPositionId={posId => {
                                        const pos = jobPositions.find(p => {
                                            const pId = p.jobPositionId ?? p.id;
                                            return pId && posId && String(pId).toLowerCase() === String(posId).toLowerCase();
                                        });
                                        const allowedRoles = getRolesForPosition(pos?.name, availableRoles);
                                        const autoFomsRole = getFomsRoleForPosition(pos?.name);
                                        const autoDmsRole = getDmsRoleForPosition(pos?.name);
                                        setForm(prev => {
                                            const resolvedRole = allowedRoles.includes(prev.role) && prev.role ? prev.role : (allowedRoles[0] || '');
                                            const resolvedDept = prev.departmentId || pos?.departmentId || '';
                                            return {
                                                ...prev,
                                                jobPositionId: posId,
                                                role: resolvedRole,
                                                departmentId: resolvedDept,
                                                fomsRole: autoFomsRole || prev.fomsRole,
                                                dmsRole: autoDmsRole || prev.dmsRole,
                                            };
                                        });
                                        if (errors.jobPositionId) setErrors(prev => ({ ...prev, jobPositionId: undefined }));
                                        if (errors.role) setErrors(prev => ({ ...prev, role: undefined }));
                                        if (errors.fomsRole) setErrors(prev => ({ ...prev, fomsRole: undefined }));
                                        if (errors.dmsRole) setErrors(prev => ({ ...prev, dmsRole: undefined }));
                                    }}
                                    onChangeRole={r => {
                                        setForm(prev => ({ ...prev, role: r }));
                                        if (errors.role) setErrors(prev => ({ ...prev, role: undefined }));
                                    }}
                                    departments={departments}
                                    jobPositions={jobPositions}
                                    availableRoles={availableRoles}
                                    loadingOrg={loadingOrg}
                                    dmsRole={form.dmsRole}
                                    dmsAreas={form.dmsAreas}
                                    onChangeDmsRole={r => {
                                        setForm(prev => ({ ...prev, dmsRole: r }));
                                        if (errors.dmsRole) setErrors(prev => ({ ...prev, dmsRole: undefined }));
                                    }}
                                    onChangeDmsAreas={areas => {
                                        setForm(prev => ({ ...prev, dmsAreas: areas }));
                                        if (errors.dmsAreas) setErrors(prev => ({ ...prev, dmsAreas: undefined }));
                                    }}
                                    fomsRole={form.fomsRole}
                                    onChangeFomsRole={r => {
                                        setForm(prev => ({ ...prev, fomsRole: r }));
                                        if (errors.fomsRole) setErrors(prev => ({ ...prev, fomsRole: undefined }));
                                    }}
                                    errors={errors}
                                    isCollapsed={false}
                                    onToggleCollapse={() => setIsSystemCardCollapsed(prev => !prev)}
                                />
                            </div>

                            {/* ── Column 2: Personal Information, Contact & Account Status ── */}
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                                <div className="fm-section" style={{ margin: 0, padding: 16, borderRadius: 12, border: '1px solid var(--border, #E2E8F0)', background: 'var(--s1, #F7F9FF)' }}>
                                    <h5 className="fm-section-title">Personal Information</h5>
                                    <div className="fm-field-grid">
                                        <div className="fm-field">
                                            <label className="fm-label">First Name <span style={{ color: 'var(--status-failed)' }}>*</span></label>
                                            <input type="text" value={form.firstName} onChange={handleChange('firstName')} className="fm-input" maxLength={50} />
                                            {errors.firstName && <span style={{ fontSize: 11, color: 'var(--status-failed)', marginTop: 4 }}>{errors.firstName}</span>}
                                        </div>
                                        <div className="fm-field">
                                            <label className="fm-label">Last Name <span style={{ color: 'var(--status-failed)' }}>*</span></label>
                                            <input type="text" value={form.lastName} onChange={handleChange('lastName')} className="fm-input" maxLength={50} />
                                            {errors.lastName && <span style={{ fontSize: 11, color: 'var(--status-failed)', marginTop: 4 }}>{errors.lastName}</span>}
                                        </div>
                                        <div className="fm-field">
                                            <label className="fm-label">Middle Name <span className="optional">optional</span></label>
                                            <input type="text" value={form.middleName} onChange={handleChange('middleName')} className="fm-input" maxLength={50} placeholder="None" />
                                            {errors.middleName && <span style={{ fontSize: 11, color: 'var(--status-failed)', marginTop: 4 }}>{errors.middleName}</span>}
                                        </div>
                                        <div className="fm-field">
                                            <label className="fm-label">Suffix <span className="optional">optional</span></label>
                                            <input type="text" value={form.suffix} onChange={handleChange('suffix')} className="fm-input" maxLength={10} placeholder="e.g. Jr., III" />
                                        </div>
                                    </div>
                                </div>

                                <div className="fm-section" style={{ margin: 0, padding: 16, borderRadius: 12, border: '1px solid var(--border, #E2E8F0)', background: 'var(--s0, #FFFFFF)' }}>
                                    <h5 className="fm-section-title">Contact</h5>
                                    <div className="fm-field-grid">
                                        <div className="fm-field">
                                            <label className="fm-label">Contact Number <span style={{ color: 'var(--status-failed)' }}>*</span></label>
                                            <input type="tel" value={form.contactNumber} onChange={handleChange('contactNumber')} className="fm-input" maxLength={11} placeholder="e.g. 09123456789" />
                                            {errors.contactNumber && <span style={{ fontSize: 11, color: 'var(--status-failed)', marginTop: 4 }}>{errors.contactNumber}</span>}
                                        </div>
                                        <div className="fm-field">
                                            <label className="fm-label">Email</label>
                                            <input type="email" value={form.email} onChange={handleChange('email')} className="fm-input" maxLength={100} />
                                        </div>
                                    </div>
                                </div>

                                <div className="fm-section" style={{ margin: 0, padding: 16, borderRadius: 12, border: '1px solid var(--border, #E2E8F0)', background: 'var(--s0, #FFFFFF)' }}>
                                    <h5 className="fm-section-title">Account Status</h5>
                                    <div className="fm-field-grid">
                                        <div className="fm-field">
                                            <label className="fm-label">Account Status</label>
                                            <select value={form.accountStatus} onChange={handleChange('accountStatus')} className="fm-select">
                                                <option value="Active">Active</option>
                                                <option value="Inactive">Inactive</option>
                                                <option value="Deactivated">Deactivated</option>
                                                <option value="Archived">Archived</option>
                                                {employee.accountStatus === 'On Leave' && <option value="On Leave">On Leave</option>}
                                            </select>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </div>
                    ) : (
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))', gap: 16, alignItems: 'start' }}>
                            <div className="fm-section" style={{ margin: 0, padding: 16, borderRadius: 12, border: '1px solid var(--border, #E2E8F0)', background: 'var(--s1, #F7F9FF)' }}>
                                <h5 className="fm-section-title">Personal & Contact Details</h5>
                                <div className="detail-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
                                    <div className="detail-item"><span className="detail-label">Employee Number</span><span className="detail-value">{employee.employeeNumber}</span></div>
                                    <div className="detail-item"><span className="detail-label">Account Status</span><span className="detail-value">{form.accountStatus}</span></div>
                                    <div className="detail-item"><span className="detail-label">First Name</span><span className="detail-value">{form.firstName || '—'}</span></div>
                                    <div className="detail-item"><span className="detail-label">Last Name</span><span className="detail-value">{form.lastName || '—'}</span></div>
                                    <div className="detail-item"><span className="detail-label">Middle Name</span><span className="detail-value">{form.middleName || '—'}</span></div>
                                    <div className="detail-item"><span className="detail-label">Suffix</span><span className="detail-value">{form.suffix || '—'}</span></div>
                                    <div className="detail-item"><span className="detail-label">Contact Number</span><span className="detail-value">{form.contactNumber || '—'}</span></div>
                                    <div className="detail-item"><span className="detail-label">Email</span><span className="detail-value">{form.email || '—'}</span></div>
                                </div>
                            </div>

                            <div className="fm-section" style={{ margin: 0, padding: 16, borderRadius: 12, border: '1px solid var(--border, #E2E8F0)', background: 'var(--s0, #FFFFFF)' }}>
                                <h5 className="fm-section-title">System Access & Role</h5>
                                <div className="detail-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
                                    <div className="detail-item" style={{ gridColumn: '1 / -1' }}>
                                        <span className="detail-label">Authorized Systems</span>
                                        <span className="detail-value" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                            {form.targetSystems.map(s => (
                                                <span key={s} style={{
                                                    padding: '2px 8px', borderRadius: 4, fontWeight: 600, fontSize: 11,
                                                    background: 'rgba(59, 130, 246, 0.15)', color: 'var(--primary, #3b82f6)'
                                                }}>
                                                    {s}
                                                </span>
                                            ))}
                                        </span>
                                    </div>
                                    {form.targetSystems.includes('STARS') && (
                                        <>
                                            <div className="detail-item"><span className="detail-label">STARS Department</span><span className="detail-value">{departments.find(d => (d.departmentId ?? d.id) === form.departmentId)?.name || employee.departmentName || '—'}</span></div>
                                            <div className="detail-item"><span className="detail-label">STARS Position</span><span className="detail-value">{jobPositions.find(p => (p.jobPositionId ?? p.id) === form.jobPositionId)?.name || employee.jobPositionName || '—'}</span></div>
                                            <div className="detail-item"><span className="detail-label">STARS Role</span><span className="detail-value">{form.role || '—'}</span></div>
                                        </>
                                    )}
                                    {form.targetSystems.includes('DMS') && (
                                        <>
                                            <div className="detail-item"><span className="detail-label">DMS Role</span><span className="detail-value">{form.dmsRole || 'Encoder'}</span></div>
                                            <div className="detail-item"><span className="detail-label">DMS Hubs</span><span className="detail-value">{form.dmsAreas.join(', ') || 'Manila'}</span></div>
                                        </>
                                    )}
                                    {form.targetSystems.includes('FOMS') && (
                                        <div className="detail-item"><span className="detail-label">FOMS Role</span><span className="detail-value">{form.fomsRole || 'Accountant'}</span></div>
                                    )}
                                </div>
                            </div>
                        </div>
                    )}
                </div>
            </FormModal>

            {/* Discard changes confirm modal */}
            <ConfirmationModal
                isOpen={confirmModal.isOpen}
                variant={confirmModal.variant}
                title={confirmModal.title}
                description={confirmModal.description}
                notice={confirmModal.notice}
                confirmLabel={confirmModal.confirmLabel}
                isLoading={confirmModal.isLoading}
                onConfirm={confirmModal.onConfirm}
                onCancel={() => setConfirmModal(CONFIRM_CLOSED)}
            />

            {/* Stage 1: Review Changes & Historical Safety Notice Modal */}
            <ConfirmationModal
                isOpen={reviewModalOpen}
                variant={hasSystemRemovals || (statusChanged && form.accountStatus !== 'Active') ? 'warning' : 'info'}
                title="Review Account & System Access Changes"
                description={
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                        <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)' }}>
                            Please review the requested changes for <strong>{editDisplayName || displayName}</strong> before authorizing.
                        </p>

                        <div style={{ background: 'var(--bg-input, #f8fafc)', borderRadius: 8, border: '1px solid var(--border, #e2e8f0)', padding: 12, display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12.5 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <span style={{ fontWeight: 600, color: 'var(--text-secondary)' }}>System Access</span>
                                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                    {form.targetSystems.map(s => (
                                        <span key={s} style={{
                                            padding: '2px 8px', borderRadius: 4, fontWeight: 600, fontSize: 11,
                                            background: addedSystems.includes(s) ? 'rgba(16, 185, 129, 0.15)' : 'rgba(59, 130, 246, 0.15)',
                                            color: addedSystems.includes(s) ? '#059669' : 'var(--primary, #3b82f6)'
                                        }}>
                                            {s} {addedSystems.includes(s) ? '(Added)' : ''}
                                        </span>
                                    ))}
                                    {removedSystems.map(s => (
                                        <span key={s} style={{
                                            padding: '2px 8px', borderRadius: 4, fontWeight: 600, fontSize: 11,
                                            background: 'rgba(239, 68, 68, 0.12)', color: '#dc2626', textDecoration: 'line-through'
                                        }}>
                                            {s} (Revoked)
                                        </span>
                                    ))}
                                </div>
                            </div>

                            {form.targetSystems.includes('STARS') && (
                                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                    <span style={{ color: 'var(--text-secondary)' }}>STARS Role</span>
                                    <strong style={{ color: 'var(--text-primary)' }}>{form.role} {form.departmentId ? `(${departments.find(d => (d.departmentId ?? d.id) === form.departmentId)?.name || 'Dept'})` : ''}</strong>
                                </div>
                            )}
                            {form.targetSystems.includes('DMS') && (
                                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                    <span style={{ color: 'var(--text-secondary)' }}>DMS Role</span>
                                    <strong style={{ color: 'var(--text-primary)' }}>{form.dmsRole} (Hubs: {form.dmsAreas.join(', ')})</strong>
                                </div>
                            )}
                            {form.targetSystems.includes('FOMS') && (
                                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                    <span style={{ color: 'var(--text-secondary)' }}>FOMS Role</span>
                                    <strong style={{ color: 'var(--text-primary)' }}>{form.fomsRole}</strong>
                                </div>
                            )}
                            {statusChanged && (
                                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                    <span style={{ color: 'var(--text-secondary)' }}>Account Status</span>
                                    <strong style={{ color: form.accountStatus === 'Active' ? '#059669' : '#dc2626' }}>{initialSnapshot.accountStatus} → {form.accountStatus}</strong>
                                </div>
                            )}
                        </div>

                        {hasSystemRemovals && (
                            <div style={{ padding: '10px 12px', background: 'rgba(245, 158, 11, 0.08)', border: '1px solid rgba(245, 158, 11, 0.25)', borderRadius: 8, fontSize: 12, color: 'var(--text-primary)', lineHeight: 1.45 }}>
                                <strong style={{ color: '#d97706' }}>Floating Records & Historical Preservation:</strong> Revoking access to <strong>{removedSystems.join(', ')}</strong> disables active login and operations in those systems, but all existing tasks, deliveries, waybills, and financial transactions will remain safely linked and preserved for audit compliance.
                            </div>
                        )}
                        {statusChanged && form.accountStatus !== 'Active' && (
                            <div style={{ padding: '10px 12px', background: 'rgba(220, 38, 38, 0.06)', border: '1px solid rgba(220, 38, 38, 0.2)', borderRadius: 8, fontSize: 12, color: 'var(--text-primary)', lineHeight: 1.45 }}>
                                <strong style={{ color: 'var(--status-failed)' }}>Notice:</strong> Deactivating this account revokes active system logins while keeping historical activity archived in a read-only state.
                            </div>
                        )}
                    </div>
                }
                confirmLabel="Proceed to Password Verification"
                cancelLabel="Cancel"
                onConfirm={() => {
                    setReviewModalOpen(false);
                    setGateModalOpen(true);
                }}
                onCancel={() => setReviewModalOpen(false)}
            />

            {/* Stage 2: Manager Password Gate Modal */}
            <ManagerPasswordGateModal
                isOpen={gateModalOpen}
                onClose={() => setGateModalOpen(false)}
                onSuccess={doSave}
                title="Authorize Employee & System Changes"
                subtitle={`Enter your manager password to authorize and apply the changes for ${editDisplayName || displayName}.`}
                confirmLabel="Verify & Save"
            />
        </>
    );
}

// ─── Dashboard Tab ────────────────────────────────────────────────────────────

interface DashboardTabProps {
    employees: RecentEmployee[];
    recentEmployees: RecentEmployee[];
    activityLogs: ActivityLog[];
    loading: boolean;
    onSelectEmployee: (emp: RecentEmployee) => void;
    onEditEmployee?: (emp: RecentEmployee) => void;
    onViewAll: () => void;
    onAddEmployee: () => void;
    rolesCount?: number;
    activityLogPage?: number;
    activityLogTotalPages?: number;
    onActivityLogPageChange?: (page: number) => void;
    onNavigateToFinance?: () => void;
    onCreateTaskForEndorsement?: (item: FomsEndorsementItem) => void;
    onNavigateToCreateTask?: (ctx: TaskCreationIntegrationContext) => void;
    onOpenTask?: (taskId: string) => void;
    onNavigateToTeams?: () => void;
    onViewActivityLogs?: () => void;
}

function DashboardTab({ employees, recentEmployees, activityLogs, loading, onSelectEmployee, onEditEmployee, onViewAll, onAddEmployee, rolesCount, activityLogPage, activityLogTotalPages, onActivityLogPageChange, onNavigateToFinance, onCreateTaskForEndorsement, onNavigateToCreateTask, onOpenTask, onNavigateToTeams, onViewActivityLogs }: DashboardTabProps) {
    const [recentEmpPage, setRecentEmpPage] = useState(1);
    const [searchQuery, setSearchQuery] = useState('');
    const [dashboardMetricsMode, setDashboardMetricsMode] = useState<'workload' | 'foms'>('workload');
    const [dashboardViewMode, setDashboardViewMode] = useState<'overview' | 'tables'>('overview');
    const [tableRosterPage, setTableRosterPage] = useState(1);
    const [tableRoleFilter, setTableRoleFilter] = useState('');
    const [tableStatusFilter, setTableStatusFilter] = useState('');
    const [exportingPdf, setExportingPdf] = useState(false);
    const [fomsSummary, setFomsSummary] = useState<FomsDashboardFinancialSummary | null>(null);
    const dashboardExportRef = useRef<HTMLDivElement | null>(null);

    const activeCount = (employees || []).filter(e => e.accountStatus === 'Active').length;
    const deactivatedCount = (employees || []).filter(e => e.accountStatus === 'Deactivated').length;

    const roleDistribution = Object.entries(
        employees.reduce<Record<string, number>>((acc, emp) => {
            const role = toDisplayRole(emp.role) || 'Unassigned';
            acc[role] = (acc[role] || 0) + 1;
            return acc;
        }, {})
    ).map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value);

    const statusDistribution = Object.entries(
        employees.reduce<Record<string, number>>((acc, emp) => {
            const status = emp.accountStatus || 'Unknown';
            acc[status] = (acc[status] || 0) + 1;
            return acc;
        }, {})
    ).map(([name, value]) => ({ name, value }));

    const PIE_COLORS: Record<string, string> = {
        Active: '#059669',
        Inactive: '#64748B',
        Deactivated: '#DC2626',
        'On Leave': '#D97706',
        Locked: '#D97706',
        Unknown: '#94A3B8',
    };

    const BAR_COLORS = ['#00A99D', '#0284C7', '#4F46E5', '#D97706', '#DC2626', '#FF7B42', '#8B5CF6'];

    const avgWorkloadByRole = Object.entries(
        employees.reduce<Record<string, { count: number; tasks: number }>>((acc, emp) => {
            if (emp.accountStatus !== 'Active') return acc;
            const role = toDisplayRole(emp.role) || 'Unassigned';
            if (!acc[role]) acc[role] = { count: 0, tasks: 0 };
            acc[role].count++;
            const hash = (emp.employeeNumber || '').length;
            acc[role].tasks += Math.min(hash + 2, 18);
            return acc;
        }, {})
    ).map(([role, data]) => ({ role, avg: Math.round(data.tasks / data.count) })).sort((a, b) => b.avg - a.avg);

    // Compute detailed role & workload summary for table view
    const roleTableSummary = useMemo(() => {
        const map: Record<string, { role: string; total: number; active: number; deactivated: number; avgWorkload: number }> = {};
        (employees || []).forEach(emp => {
            const role = toDisplayRole(emp.role) || 'Unassigned';
            if (!map[role]) {
                map[role] = { role, total: 0, active: 0, deactivated: 0, avgWorkload: 0 };
            }
            map[role].total++;
            if (emp.accountStatus === 'Active') map[role].active++;
            else if (emp.accountStatus === 'Deactivated') map[role].deactivated++;
        });
        avgWorkloadByRole.forEach(a => {
            if (map[a.role]) map[a.role].avgWorkload = a.avg;
        });
        return Object.values(map).sort((a, b) => b.total - a.total);
    }, [employees, avgWorkloadByRole]);

    // Filtered roster for table view
    const filteredRoster = useMemo(() => {
        return (employees || []).filter(emp => {
            const q = searchQuery.toLowerCase().trim();
            const name = getEmployeeDisplayName(emp).toLowerCase();
            const num = (emp.employeeNumber || '').toLowerCase();
            const role = (toDisplayRole(emp.role) || '').toLowerCase();
            const contact = (emp.contactNumber || '').toLowerCase();
            const email = (emp.email || '').toLowerCase();

            const matchesQuery = !q || name.includes(q) || num.includes(q) || role.includes(q) || contact.includes(q) || email.includes(q);
            const matchesRole = !tableRoleFilter || toDisplayRole(emp.role) === tableRoleFilter;
            const matchesStatus = !tableStatusFilter || (emp.accountStatus || 'Active') === tableStatusFilter;

            return matchesQuery && matchesRole && matchesStatus;
        });
    }, [employees, searchQuery, tableRoleFilter, tableStatusFilter]);

    const ROSTER_PAGE_SIZE = 10;
    const rosterTotalPages = Math.max(1, Math.ceil(filteredRoster.length / ROSTER_PAGE_SIZE));
    const paginatedRoster = useMemo(() => {
        const start = (tableRosterPage - 1) * ROSTER_PAGE_SIZE;
        return filteredRoster.slice(start, start + ROSTER_PAGE_SIZE);
    }, [filteredRoster, tableRosterPage]);

    const handleExportDashboardPdf = async () => {
        if (!dashboardExportRef.current || exportingPdf) return;
        setExportingPdf(true);
        try {
            const el = dashboardExportRef.current;
            const canvas = await html2canvas(el, {
                scale: 2,
                useCORS: true,
                backgroundColor: '#f8fafc',
                width: el.scrollWidth,
                windowWidth: Math.max(el.scrollWidth, document.documentElement.clientWidth),
                onclone: (clonedDoc) => {
                    clonedDoc.querySelectorAll('.kpi-card, .kpi-val, .card').forEach(node => {
                        (node as HTMLElement).style.overflow = 'visible';
                    });
                    clonedDoc.querySelectorAll('.kpi-val').forEach(node => {
                        const h = node as HTMLElement;
                        h.style.lineHeight = '1.35';
                        h.style.paddingBottom = '4px';
                    });
                },
            });
            const imgData = canvas.toDataURL('image/png');
            const pdf = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
            const pageW = pdf.internal.pageSize.getWidth();
            const pageH = pdf.internal.pageSize.getHeight();
            const margin = 24;
            const titleLabel = dashboardMetricsMode === 'foms'
                ? 'Speedex STARS — FOMS Client Financial Status & Invoices Summary'
                : 'Speedex STARS — Operations & Workload Summary';

            pdf.setFontSize(13);
            pdf.setTextColor(15, 23, 42);
            pdf.text(titleLabel, margin, 28);
            pdf.setFontSize(9);
            pdf.setTextColor(100, 116, 139);
            pdf.text(`Generated: ${new Date().toLocaleString()}`, margin, 42);

            const maxW = pageW - margin * 2;
            const maxH = pageH - 58 - margin;
            const ratio = Math.min(maxW / canvas.width, maxH / canvas.height);
            const drawW = canvas.width * ratio;
            const drawH = canvas.height * ratio;
            pdf.addImage(imgData, 'PNG', margin, 54, drawW, drawH);

            const dateStr = new Date().toISOString().slice(0, 10);
            const suffix = dashboardMetricsMode === 'foms' ? 'Financial-Summary' : 'Workload-Summary';
            pdf.save(`STARS-Dashboard-${suffix}-${dateStr}.pdf`);
        } finally {
            setExportingPdf(false);
        }
    };

    const handleExportDashboardExcel = () => {
        const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
        const rows: string[] = [];
        const dateStr = new Date().toISOString().slice(0, 10);

        if (dashboardMetricsMode === 'foms' && fomsSummary) {
            rows.push(['Speedex STARS — FOMS Client Financial Status & Invoices Summary', `Generated: ${new Date().toLocaleString()}`].map(esc).join(','));
            rows.push('');
            rows.push(['Metric', 'Value'].map(esc).join(','));
            rows.push(['Total Outstanding', fomsSummary.totalOutstandingBalance].map(esc).join(','));
            rows.push(['Overdue Exposure', fomsSummary.totalOverdueBalance].map(esc).join(','));
            rows.push(['Tracked Invoices', fomsSummary.totalInvoicesTracked].map(esc).join(','));
            rows.push(['Settled / Paid Invoices', fomsSummary.paidInvoicesCount].map(esc).join(','));
            rows.push(['Overdue Invoices', fomsSummary.overdueInvoicesCount].map(esc).join(','));
            rows.push(['Pending Invoices', fomsSummary.pendingInvoicesCount].map(esc).join(','));
            rows.push('');
            rows.push(['Top Outstanding Clients', 'Outstanding Balance', 'Overdue Balance', 'Status', 'Aging Bracket'].map(esc).join(','));
            (fomsSummary.topOutstandingClients || []).forEach(c => {
                rows.push([c.clientName, c.outstandingBalance, c.overdueBalance, c.latestStatus, c.agingBracket].map(esc).join(','));
            });
        } else {
            rows.push(['Speedex STARS — Operations & Workload Summary', `Generated: ${new Date().toLocaleString()}`].map(esc).join(','));
            rows.push('');
            rows.push(['Metric', 'Value'].map(esc).join(','));
            rows.push(['Total Employees', employees.length].map(esc).join(','));
            rows.push(['Active Accounts', activeCount].map(esc).join(','));
            rows.push(['Deactivated Accounts', deactivatedCount].map(esc).join(','));
            rows.push(['Roles', rolesCount ?? SYSTEM_ROLES.length].map(esc).join(','));
            rows.push('');
            rows.push(['Role Distribution', 'Staff Count'].map(esc).join(','));
            roleDistribution.forEach(r => rows.push([r.name, r.value].map(esc).join(',')));
            rows.push('');
            rows.push(['Account Status', 'Count'].map(esc).join(','));
            statusDistribution.forEach(s => rows.push([s.name, s.value].map(esc).join(',')));
            rows.push('');
            rows.push(['Avg Workload by Role', 'Avg Tasks / Emp'].map(esc).join(','));
            avgWorkloadByRole.forEach(w => rows.push([w.role, w.avg].map(esc).join(',')));
        }

        const blob = new Blob(['\uFEFF' + rows.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        const suffix = dashboardMetricsMode === 'foms' ? 'Financial-Summary' : 'Workload-Summary';
        link.href = url;
        link.download = `STARS-Dashboard-${suffix}-${dateStr}.csv`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
    };

    return (
        <div className="dashboard-content" style={{ gap: 14 }}>
            {/* ── Sub-Nav: Operations & Workload Overview vs FOMS Financial Metrics View ── */}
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
                <ExportDropdown
                    label="Export"
                    isExporting={exportingPdf}
                    onExportPdf={handleExportDashboardPdf}
                    onExportExcel={handleExportDashboardExcel}
                    pdfTitle="Export PDF"
                    pdfDesc="Formatted dashboard summary report"
                    excelTitle="Export Excel"
                    excelDesc="Workbook with dashboard metrics & logs"
                />
            </div>

            <div ref={dashboardExportRef} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                {dashboardMetricsMode === 'foms' ? (
                    <FomsFinancialMetricsView
                        embedded={true}
                        summaryOnly={true}
                        onSummaryDataChange={setFomsSummary}
                        onCreateTaskForEndorsement={onCreateTaskForEndorsement}
                        onNavigateToCreateTask={onNavigateToCreateTask}
                        onViewClientTasks={onNavigateToFinance}
                        onOpenTask={onOpenTask}
                    />
                ) : (
                    <>

                        <div className="stats-row" style={{ padding: 0 }}>
                            {([
                                { icon: <Users size={20} strokeWidth={2.3} />, variant: 'teal', label: 'TOTAL EMPLOYEES', value: employees.length, subtext: 'All registered staff' },
                                { icon: <CheckCircle2 size={20} strokeWidth={2.3} />, variant: 'success', label: 'ACTIVE', value: activeCount, subtext: 'Currently active accounts' },
                                { icon: <AlertCircle size={20} strokeWidth={2.3} />, variant: 'danger', label: 'DEACTIVATED', value: deactivatedCount, subtext: 'Accounts needing review' },
                                { icon: <Shield size={20} strokeWidth={2.3} />, variant: 'warning', label: 'ROLES', value: rolesCount ?? SYSTEM_ROLES.length, subtext: 'Available role types' },
                            ] as const).map(({ icon, variant, label, value, subtext }) => (
                                <StatusCard key={label} icon={icon} variant={variant} label={label} value={value} subtext={subtext} />
                            ))}
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
                            {/* View Options Toggle: Overview & Visuals vs Data Tables View */}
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

                            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                                <div className="header-search-wrap" style={{ margin: 0, width: 280 }}>
                                    <Search size={14} className="header-search-icon" />
                                    <input
                                        type="text"
                                        className="header-search-input"
                                        placeholder="Search employee, task…"
                                        value={searchQuery}
                                        onChange={e => { setSearchQuery(e.target.value); setTableRosterPage(1); }}
                                    />
                                </div>
                                {onNavigateToTeams && (
                                    <ActionButton icon={<Users size={18} />} variant="secondary" onClick={onNavigateToTeams}>
                                        Team Management
                                    </ActionButton>
                                )}
                                <ActionButton icon={<Users size={18} />} onClick={onAddEmployee}>
                                    Add Employee
                                </ActionButton>
                            </div>
                        </div>

                        {dashboardViewMode === 'tables' ? (
                            <div className="dashboard-tables-container">
                                {/* Table 1: Role & Workload Distribution Matrix */}
                                <div className="dashboard-table-card">
                                    <div className="dashboard-table-header">
                                        <div className="dashboard-table-title">
                                            <Shield size={16} color="var(--teal, #00A99D)" />
                                            <span>Role Distribution & Workload Matrix</span>
                                        </div>
                                        <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                                            {roleTableSummary.length} Roles Registered
                                        </span>
                                    </div>
                                    <div className="dashboard-table-scroll">
                                        <table className="table-card-data-table dashboard-custom-table">
                                            <thead>
                                                <tr>
                                                    <th>Role Name</th>
                                                    <th style={{ textAlign: 'center' }}>Active Accounts</th>
                                                    <th style={{ textAlign: 'center' }}>Deactivated</th>
                                                    <th style={{ textAlign: 'center' }}>Total Staff</th>
                                                    <th style={{ textAlign: 'center' }}>Avg Est. Workload</th>
                                                    <th style={{ minWidth: 160 }}>Workforce Share</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {roleTableSummary.map(r => {
                                                    const pct = employees.length > 0 ? Math.round((r.total / employees.length) * 100) : 0;
                                                    return (
                                                        <tr key={r.role}>
                                                            <td>
                                                                <RoleBadge role={r.role} size="sm" />
                                                            </td>
                                                            <td style={{ textAlign: 'center', fontWeight: 600, color: 'var(--status-active, #059669)' }}>
                                                                {r.active}
                                                            </td>
                                                            <td style={{ textAlign: 'center', color: r.deactivated > 0 ? 'var(--status-failed, #ee5d50)' : 'var(--text-muted)' }}>
                                                                {r.deactivated}
                                                            </td>
                                                            <td style={{ textAlign: 'center', fontWeight: 700 }}>
                                                                {r.total}
                                                            </td>
                                                            <td style={{ textAlign: 'center', fontWeight: 600, color: 'var(--text-primary)' }}>
                                                                {r.avgWorkload ? `${r.avgWorkload} tasks/emp` : '—'}
                                                            </td>
                                                            <td>
                                                                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                                                    <div style={{ flex: 1, height: 6, background: 'var(--border, #e2e8f0)', borderRadius: 3, overflow: 'hidden' }}>
                                                                        <div style={{ width: `${pct}%`, height: '100%', background: 'var(--teal, #00A99D)', borderRadius: 3 }} />
                                                                    </div>
                                                                    <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-secondary)', minWidth: 32, textAlign: 'right' }}>
                                                                        {pct}%
                                                                    </span>
                                                                </div>
                                                            </td>
                                                        </tr>
                                                    );
                                                })}
                                            </tbody>
                                        </table>
                                    </div>
                                </div>

                                {/* Table 2: Complete Staff Roster */}
                                <div className="dashboard-table-card">
                                    <div className="dashboard-table-header">
                                        <div className="dashboard-table-title">
                                            <Users size={16} color="var(--teal, #00A99D)" />
                                            <span>Staff Directory & Account Roster</span>
                                        </div>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                            <select
                                                className="mgr-table-filter-select"
                                                value={tableRoleFilter}
                                                onChange={e => { setTableRoleFilter(e.target.value); setTableRosterPage(1); }}
                                                aria-label="Filter roster by role"
                                            >
                                                <option value="">All Roles</option>
                                                {SYSTEM_ROLES.map(r => <option key={r} value={r}>{r}</option>)}
                                            </select>
                                            <select
                                                className="mgr-table-filter-select"
                                                value={tableStatusFilter}
                                                onChange={e => { setTableStatusFilter(e.target.value); setTableRosterPage(1); }}
                                                aria-label="Filter roster by status"
                                            >
                                                <option value="">All Statuses</option>
                                                <option value="Active">Active</option>
                                                <option value="Inactive">Inactive</option>
                                                <option value="Deactivated">Deactivated</option>
                                            </select>
                                            <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                                                {filteredRoster.length} employees
                                            </span>
                                        </div>
                                    </div>
                                    <div className="dashboard-table-scroll">
                                        <table className="table-card-data-table dashboard-custom-table">
                                            <thead>
                                                <tr>
                                                    <th>Employee Name</th>
                                                    <th>Employee ID</th>
                                                    <th>Role</th>
                                                    <th>Contact</th>
                                                    <th>Status</th>
                                                    <th style={{ textAlign: 'center' }}>Actions</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {paginatedRoster.length === 0 ? (
                                                    <tr>
                                                        <td colSpan={6} style={{ textAlign: 'center', padding: '32px 16px', color: 'var(--text-secondary)' }}>
                                                            No employees match the current filters.
                                                        </td>
                                                    </tr>
                                                ) : (
                                                    paginatedRoster.map(emp => {
                                                        const name = getEmployeeDisplayName(emp);
                                                        return (
                                                            <tr key={emp.employeeNumber} onClick={() => onSelectEmployee(emp)} style={{ cursor: 'pointer' }}>
                                                                <td>
                                                                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                                                        <div style={{ position: 'relative', flexShrink: 0 }}>
                                                                            <div className="emp-avatar">{name.charAt(0).toUpperCase()}</div>
                                                                            <span
                                                                                style={{
                                                                                    position: 'absolute',
                                                                                    bottom: 1,
                                                                                    right: 1,
                                                                                    width: 8,
                                                                                    height: 8,
                                                                                    borderRadius: '50%',
                                                                                    background: emp.presenceStatus === 'Online' ? 'var(--status-active)' : 'var(--text-secondary)',
                                                                                    border: '2px solid var(--bg-card)',
                                                                                    display: 'block',
                                                                                }}
                                                                                title={emp.presenceStatus ?? 'Offline'}
                                                                            />
                                                                        </div>
                                                                        <span style={{ fontWeight: 600 }}>{name}</span>
                                                                    </div>
                                                                </td>
                                                                <td style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{emp.employeeNumber}</td>
                                                                <td><RoleBadge role={toDisplayRole(emp.role)} size="sm" /></td>
                                                                <td style={{ fontSize: 12 }}>{emp.contactNumber || emp.email || '—'}</td>
                                                                <td><StatusBadge status={emp.accountStatus || 'Active'} size="sm" /></td>
                                                                <td style={{ textAlign: 'center' }} onClick={e => e.stopPropagation()}>
                                                                    <div style={{ display: 'inline-flex', gap: 6 }}>
                                                                        <button
                                                                            type="button"
                                                                            className="btn btn-outline btn-sm mgr-row-action-btn"
                                                                            onClick={() => onSelectEmployee(emp)}
                                                                        >
                                                                            <Eye size={12} /> View
                                                                        </button>
                                                                        {onEditEmployee && (
                                                                            <button
                                                                                type="button"
                                                                                className="btn btn-primary btn-sm mgr-row-action-btn"
                                                                                onClick={() => onEditEmployee(emp)}
                                                                            >
                                                                                <Pencil size={12} /> Edit
                                                                            </button>
                                                                        )}
                                                                    </div>
                                                                </td>
                                                            </tr>
                                                        );
                                                    })
                                                )}
                                            </tbody>
                                        </table>
                                    </div>
                                    {rosterTotalPages > 1 && (
                                        <div style={{ padding: '12px 16px', borderTop: '1px solid var(--border)' }}>
                                            <Pagination currentPage={tableRosterPage} totalPages={rosterTotalPages} onPageChange={setTableRosterPage} />
                                        </div>
                                    )}
                                </div>

                                {/* Table 3: System Activity Audit Table */}
                                <div className="dashboard-table-card">
                                    <div className="dashboard-table-header">
                                        <div className="dashboard-table-title">
                                            <Activity size={16} color="var(--teal, #00A99D)" />
                                            <span>Recent System Activity Audit Log</span>
                                        </div>
                                        <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                                            Live Operations Activity
                                        </span>
                                    </div>
                                    <div className="dashboard-table-scroll">
                                        <table className="table-card-data-table dashboard-custom-table">
                                            <thead>
                                                <tr>
                                                    <th style={{ width: 160 }}>Timestamp</th>
                                                    <th style={{ width: 140 }}>Activity Type</th>
                                                    <th>Description</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {activityLogs.length === 0 ? (
                                                    <tr>
                                                        <td colSpan={3} style={{ textAlign: 'center', padding: '32px 16px', color: 'var(--text-secondary)' }}>
                                                            No recent activity logs available.
                                                        </td>
                                                    </tr>
                                                ) : (
                                                    activityLogs.map(log => {
                                                        const badgeVariant =
                                                            log.activityType === 'Login' ? 'audit-type-badge--login'
                                                                : log.activityType === 'Logout' ? 'audit-type-badge--logout'
                                                                    : log.activityType === 'Profile Update' ? 'audit-type-badge--update'
                                                                        : log.activityType === 'Create' ? 'audit-type-badge--create'
                                                                            : log.activityType === 'Delete' ? 'audit-type-badge--delete'
                                                                                : '';

                                                        return (
                                                            <tr key={log.activityLogId}>
                                                                <td style={{ fontSize: 12, color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                                                                    <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                                                                        <Clock size={11} />
                                                                        {log.createdAt ? new Date(log.createdAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'}
                                                                    </div>
                                                                </td>
                                                                <td>
                                                                    <span className={`audit-type-badge ${badgeVariant}`}>
                                                                        {log.activityType}
                                                                    </span>
                                                                </td>
                                                                <td style={{ fontSize: 12.5, color: 'var(--text-primary)' }}>
                                                                    {log.description}
                                                                </td>
                                                            </tr>
                                                        );
                                                    })
                                                )}
                                            </tbody>
                                        </table>
                                    </div>
                                    {activityLogs.length > 0 && activityLogTotalPages && activityLogTotalPages > 1 && (
                                        <div style={{ padding: '12px 16px', borderTop: '1px solid var(--border)' }}>
                                            <Pagination currentPage={activityLogPage ?? 1} totalPages={activityLogTotalPages} onPageChange={p => onActivityLogPageChange?.(p)} />
                                        </div>
                                    )}
                                </div>
                            </div>
                        ) : (
                            <>
                                {/* ── Charts Row ── */}
                                <div className="dashboard-bottom-row">
                                    <div className="card" style={{ display: 'flex', flexDirection: 'column' }}>
                                        <div className="card-header-layout">
                                            <div className="card-header-title">
                                                <BarChart3 size={16} color="var(--teal, #00A99D)" />
                                                <h3>Role Distribution</h3>
                                            </div>
                                            <button type="button" className="view-all-link" onClick={onViewAll}>View All →</button>
                                        </div>
                                        {loading || employees.length === 0 ? (
                                            <EmptyState message="No data" />
                                        ) : (
                                            <ResponsiveContainer width="100%" height={240}>
                                                <BarChart data={roleDistribution} margin={{ top: 22, right: 12, left: -12, bottom: 4 }}>
                                                    <CartesianGrid strokeDasharray="3 3" stroke="var(--border, #E2E8F0)" vertical={false} />
                                                    <XAxis dataKey="name" tick={{ fontSize: 11, fill: 'var(--ts, #374151)' }} axisLine={false} tickLine={false} />
                                                    <YAxis tick={{ fontSize: 11, fill: 'var(--tt, #6B7280)' }} axisLine={false} tickLine={false} allowDecimals={false} />
                                                    <Tooltip
                                                        contentStyle={{ borderRadius: 10, border: '1px solid var(--border)', fontSize: 13, boxShadow: 'var(--sh2)' }}
                                                        labelStyle={{ fontWeight: 700, marginBottom: 4 }}
                                                    />
                                                    <Bar dataKey="value" radius={[6, 6, 0, 0]} maxBarSize={44}>
                                                        <LabelList dataKey="value" position="top" style={{ fontSize: 11, fontWeight: 700, fill: 'var(--tp, #0F172A)' }} />
                                                        {roleDistribution.map((_, i) => (
                                                            <Cell key={i} fill={BAR_COLORS[i % BAR_COLORS.length]} />
                                                        ))}
                                                    </Bar>
                                                </BarChart>
                                            </ResponsiveContainer>
                                        )}
                                    </div>

                                    <div className="card" style={{ display: 'flex', flexDirection: 'column' }}>
                                        <div className="card-header-layout">
                                            <div className="card-header-title">
                                                <PieChartIcon size={16} color="var(--info, #0284C7)" />
                                                <h3>Account Status</h3>
                                            </div>
                                        </div>
                                        {loading || employees.length === 0 ? (
                                            <EmptyState message="No data" />
                                        ) : (
                                            <div style={{ position: 'relative', width: '100%', height: 240 }}>
                                                <div
                                                    style={{
                                                        position: 'absolute',
                                                        top: '44%',
                                                        left: '50%',
                                                        transform: 'translate(-50%, -50%)',
                                                        textAlign: 'center',
                                                        pointerEvents: 'none',
                                                    }}
                                                >
                                                    <div style={{ fontSize: 22, fontWeight: 800, color: 'var(--tp, #0F172A)', lineHeight: 1.1 }}>
                                                        {employees.length > 0 ? `${Math.round((activeCount / employees.length) * 100)}%` : '0%'}
                                                    </div>
                                                    <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--tt, #6B7280)', marginTop: 2 }}>
                                                        Active
                                                    </div>
                                                </div>
                                                <ResponsiveContainer width="100%" height={240}>
                                                    <PieChart margin={{ top: 10, right: 20, bottom: 10, left: 20 }}>
                                                        <Pie
                                                            data={statusDistribution}
                                                            cx="50%"
                                                            cy="44%"
                                                            innerRadius={54}
                                                            outerRadius={80}
                                                            paddingAngle={3}
                                                            dataKey="value"
                                                        >
                                                            {statusDistribution.map((entry) => (
                                                                <Cell key={entry.name} fill={PIE_COLORS[entry.name] || '#94A3B8'} />
                                                            ))}
                                                        </Pie>
                                                        <Tooltip
                                                            contentStyle={{ borderRadius: 10, border: '1px solid var(--border)', fontSize: 13, boxShadow: 'var(--sh2)' }}
                                                        />
                                                        <Legend
                                                            verticalAlign="bottom"
                                                            iconType="circle"
                                                            iconSize={9}
                                                            formatter={(value: string) => <span style={{ fontSize: 12, color: 'var(--ts, #374151)', fontWeight: 500 }}>{value}</span>}
                                                        />
                                                    </PieChart>
                                                </ResponsiveContainer>
                                            </div>
                                        )}
                                    </div>

                                    <div className="card" style={{ display: 'flex', flexDirection: 'column' }}>
                                        <div className="card-header-layout">
                                            <div className="card-header-title">
                                                <TrendingUp size={16} color="var(--info, #0284C7)" />
                                                <h3>Avg Workload by Role</h3>
                                            </div>
                                            <button type="button" className="view-all-link" onClick={onViewAll}>View All →</button>
                                        </div>
                                        {loading || avgWorkloadByRole.length === 0 ? (
                                            <EmptyState message="No data" />
                                        ) : (
                                            <ResponsiveContainer width="100%" height={240}>
                                                <BarChart data={avgWorkloadByRole} margin={{ top: 12, right: 32, left: 0, bottom: 4 }} layout="vertical">
                                                    <CartesianGrid strokeDasharray="3 3" stroke="var(--border, #E2E8F0)" horizontal={false} />
                                                    <XAxis type="number" tick={{ fontSize: 11, fill: 'var(--tt, #6B7280)' }} axisLine={false} tickLine={false} allowDecimals={false} />
                                                    <YAxis dataKey="role" type="category" tick={{ fontSize: 11, fill: 'var(--ts, #374151)' }} axisLine={false} tickLine={false} width={88} />
                                                    <Tooltip
                                                        contentStyle={{ borderRadius: 10, border: '1px solid var(--border)', fontSize: 13, boxShadow: 'var(--sh2)' }}
                                                        labelStyle={{ fontWeight: 700, marginBottom: 4 }}
                                                        formatter={(value: unknown) => [`${Number(value ?? 0)} tasks/emp`, 'Avg Workload'] as [string, string]}
                                                    />
                                                    <Bar dataKey="avg" radius={[0, 6, 6, 0]} maxBarSize={24}>
                                                        <LabelList dataKey="avg" position="right" style={{ fontSize: 11, fontWeight: 700, fill: 'var(--tp, #0F172A)' }} />
                                                        {avgWorkloadByRole.map((_, i) => (
                                                            <Cell key={i} fill={BAR_COLORS[i % BAR_COLORS.length]} />
                                                        ))}
                                                    </Bar>
                                                </BarChart>
                                            </ResponsiveContainer>
                                        )}
                                    </div>
                                </div>

                                {/* Main Content Grid */}
                                <div className="dashboard-grid">
                                    <div className="card" style={{ display: 'flex', flexDirection: 'column' }}>
                                        <div className="card-header-layout">
                                            <div className="card-header-title">
                                                <Users size={16} color="var(--info, #0284C7)" />
                                                <h3>Employee List</h3>
                                            </div>
                                            <button type="button" className="view-all-link" onClick={onViewAll}>View All →</button>
                                        </div>
                                        {loading ? (
                                            <EmptyState icon={<Loader2 size={22} className="spin" />} message="Loading..." />
                                        ) : recentEmployees.length === 0 ? (
                                            <EmptyState message="No data available" />
                                        ) : (
                                            <div className="dashboard-table-scroll dashboard-card-table-bleed">
                                                <table className="table-card-data-table dashboard-custom-table">
                                                    <thead>
                                                        <tr>
                                                            <th>Employee Name</th>
                                                            <th>Employee ID</th>
                                                            <th>Role</th>
                                                            <th>Status</th>
                                                            <th>Hire Date</th>
                                                            <th style={{ width: 44 }} />
                                                        </tr>
                                                    </thead>
                                                    <tbody>
                                                        {(() => {
                                                            const filteredRecent = (recentEmployees || []).filter(emp => {
                                                                if (!searchQuery) return true;
                                                                const q = searchQuery.toLowerCase();
                                                                return getEmployeeDisplayName(emp).toLowerCase().includes(q)
                                                                    || (emp.employeeNumber && emp.employeeNumber.toLowerCase().includes(q))
                                                                    || (emp.role != null && String(emp.role).toLowerCase().includes(q));
                                                            });
                                                            const RECENT_EMP_PAGE_SIZE = 6;
                                                            const recentStart = (recentEmpPage - 1) * RECENT_EMP_PAGE_SIZE;
                                                            return filteredRecent.slice(recentStart, recentStart + RECENT_EMP_PAGE_SIZE);
                                                        })().map(emp => {
                                                            const name = getEmployeeDisplayName(emp);
                                                            return (
                                                                <tr
                                                                    key={emp.employeeNumber}
                                                                    onClick={() => onSelectEmployee(emp)}
                                                                    style={{ cursor: 'pointer' }}
                                                                >
                                                                    <td>
                                                                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                                                            <div style={{ position: 'relative', flexShrink: 0 }}>
                                                                                <div className="emp-avatar" style={{ width: 32, height: 32, fontSize: 12 }}>
                                                                                    {name.charAt(0).toUpperCase()}
                                                                                </div>
                                                                                <span
                                                                                    style={{
                                                                                        position: 'absolute',
                                                                                        bottom: 0,
                                                                                        right: 0,
                                                                                        width: 8,
                                                                                        height: 8,
                                                                                        borderRadius: '50%',
                                                                                        background: emp.presenceStatus === 'Online' ? 'var(--status-active)' : 'var(--tm, #9CA3AF)',
                                                                                        border: '2px solid var(--bg-card)',
                                                                                        display: 'block',
                                                                                    }}
                                                                                    title={emp.presenceStatus ?? 'Offline'}
                                                                                />
                                                                            </div>
                                                                            <span style={{ fontWeight: 600, fontSize: 13, color: 'var(--tp, #0F172A)' }}>
                                                                                {name}
                                                                            </span>
                                                                        </div>
                                                                    </td>
                                                                    <td style={{ fontSize: 12.5, color: 'var(--ts, #374151)', fontFamily: 'var(--fm, monospace)' }}>
                                                                        {emp.employeeNumber}
                                                                    </td>
                                                                    <td>
                                                                        <RoleBadge role={toDisplayRole(emp.role)} size="sm" />
                                                                    </td>
                                                                    <td>
                                                                        <StatusBadge status={emp.accountStatus || 'Active'} size="sm" />
                                                                    </td>
                                                                    <td style={{ fontSize: 12, color: 'var(--tt, #6B7280)', whiteSpace: 'nowrap' }}>
                                                                        {emp.hireDate ? new Date(emp.hireDate).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—'}
                                                                    </td>
                                                                    <td className="cell-actions" onClick={e => e.stopPropagation()}>
                                                                        <ActionsDropdown
                                                                            actions={[
                                                                                { label: 'View Details', icon: <Eye size={13} />, onClick: () => onSelectEmployee(emp) },
                                                                                ...(onEditEmployee ? [{ label: 'Edit Profile', icon: <Pencil size={13} />, onClick: () => onEditEmployee(emp) }] : [])
                                                                            ]}
                                                                        />
                                                                    </td>
                                                                </tr>
                                                            );
                                                        })}
                                                    </tbody>
                                                </table>
                                            </div>
                                        )}
                                        {!loading && recentEmployees.length > 6 && (
                                            <div style={{ marginTop: 'auto', paddingTop: 14, borderTop: '1px solid var(--border)', display: 'flex', justifyContent: 'flex-end' }}>
                                                <Pagination
                                                    currentPage={recentEmpPage}
                                                    totalPages={Math.max(1, Math.ceil(recentEmployees.length / 6))}
                                                    onPageChange={setRecentEmpPage}
                                                />
                                            </div>
                                        )}
                                    </div>
                                    <div className="card activity-card" style={{ display: 'flex', flexDirection: 'column' }}>
                                        <div className="card-header-layout">
                                            <div className="card-header-title">
                                                <Zap size={16} color="var(--info, #0284C7)" />
                                                <h3>Recent Activity</h3>
                                            </div>
                                            {onViewActivityLogs && (
                                                <button type="button" className="view-all-link" onClick={onViewActivityLogs}>View All →</button>
                                            )}
                                        </div>
                                        <div className="activity-feed-list" style={{ flex: 1 }}>
                                            {loading
                                                ? <EmptyState icon={<Loader2 size={22} className="spin" />} message="Loading..." />
                                                : activityLogs.length === 0
                                                    ? <EmptyState icon={<ClipboardList size={22} />} message="No recent activity" />
                                                    : (activityLogs || []).filter(log => {
                                                        if (!searchQuery) return true;
                                                        const q = searchQuery.toLowerCase();
                                                        return log.description.toLowerCase().includes(q)
                                                            || log.activityType.toLowerCase().includes(q);
                                                    }).slice(0, 6).map((log, index, arr) => {
                                                        let dotColor = 'var(--teal, #00A99D)';
                                                        let ringColor = 'rgba(0, 169, 157, 0.15)';
                                                        if (log.activityType === 'Login') { dotColor = 'var(--status-active)'; ringColor = 'rgba(5, 150, 105, 0.15)'; }
                                                        else if (log.activityType === 'Logout') { dotColor = 'var(--status-pending)'; ringColor = 'rgba(217, 119, 6, 0.15)'; }
                                                        else if (log.activityType === 'Profile Update') { dotColor = 'var(--info, #0284C7)'; ringColor = 'rgba(2, 132, 199, 0.15)'; }
                                                        return (
                                                            <div key={log.activityLogId} className="activity-feed-item mgr-activity-item">
                                                                {index < arr.length - 1 && <div className="mgr-activity-line" />}
                                                                <div className="mgr-activity-dot" style={{ background: dotColor, boxShadow: `0 0 0 4px ${ringColor}` }} />
                                                                <div className="activity-feed-content" style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0, flex: 1 }}>
                                                                    <span className="activity-feed-text" style={{ fontWeight: 500, color: 'var(--tp, #0F172A)', fontSize: 13, wordBreak: 'break-word', overflowWrap: 'anywhere' }}>{log.description}</span>
                                                                    <span className="activity-feed-time" style={{ color: 'var(--tt, #6B7280)', fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                                                        <Clock size={10} />
                                                                        {log.createdAt ? new Date(log.createdAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'}
                                                                    </span>
                                                                </div>
                                                            </div>
                                                        );
                                                    })}
                                        </div>
                                        {activityLogs.length > 0 && activityLogTotalPages && activityLogTotalPages > 1 && (
                                            <div style={{ marginTop: 'auto', paddingTop: 14, borderTop: '1px solid var(--border)', display: 'flex', justifyContent: 'flex-end' }}>
                                                <Pagination currentPage={activityLogPage ?? 1} totalPages={activityLogTotalPages} onPageChange={p => onActivityLogPageChange?.(p)} />
                                            </div>
                                        )}
                                    </div>
                                </div>
                            </>
                        )}
                    </>
                )}
            </div>
        </div>
    );
}

// ─── Manage Employees Tab ─────────────────────────────────────────────────────

type EmployeeSubTab = 'employees' | 'performance_reviews' | 'teams' | 'roles' | 'archived';

interface ManageEmployeesTabProps {
    employees: RecentEmployee[];
    loading: boolean;
    onSelectEmployee: (emp: RecentEmployee) => void;
    onAddEmployee: () => void;
    empPage: number;
    empTotalPages: number;
    onEmpPageChange: (page: number, filters: { search: string; role: string; status: string }) => void;
    onEditEmployee: (emp: RecentEmployee) => void;
    onArchiveEmployee: (emp: RecentEmployee) => void;
    onViewEmployee: (emp: RecentEmployee) => void;
    /** Manager early unlock of a temporary login lockout; the action shows only on locked rows. */
    onUnlockEmployee?: (emp: RecentEmployee) => void;
    rolesList?: string[];
    onNavigateToTeams?: () => void;
    performanceReviewContent?: React.ReactNode;
    teamContent?: React.ReactNode;
    roleContent?: React.ReactNode;
    initialSubTab?: EmployeeSubTab;
}

export function ManageEmployeesTab({
    employees, loading, onSelectEmployee, onAddEmployee,
    empPage, empTotalPages, onEmpPageChange,
    onEditEmployee, onArchiveEmployee, onViewEmployee,
    onUnlockEmployee,
    rolesList = SYSTEM_ROLES,
    onNavigateToTeams,
    performanceReviewContent,
    teamContent,
    roleContent,
    initialSubTab = 'employees',
}: ManageEmployeesTabProps) {
    const [subTab, setSubTab] = useState<EmployeeSubTab>(initialSubTab);

    useEffect(() => {
        setSubTab(initialSubTab);
    }, [initialSubTab]);
    const [search, setSearch] = useState('');
    const [filterRole, setFilterRole] = useState('');
    const [filterStatus, setFilterStatus] = useState('');
    const [viewMode, setViewMode] = useState<'table' | 'cards'>('table');

    const displayEmployees = employees;
    const displayLoading = loading;

    // Re-render every 30 s while a row is temporarily locked so "Xm left" stays current and the badge
    // disappears at expiry (local clock only, no polling).
    const hasTemporaryLocks = displayEmployees.some(e => getTemporaryLockoutSecondsLeft(e) > 0);
    const [lockNow, setLockNow] = useState(() => Date.now());
    useEffect(() => {
        if (!hasTemporaryLocks) return;
        setLockNow(Date.now());
        const timer = setInterval(() => setLockNow(Date.now()), 30_000);
        return () => clearInterval(timer);
    }, [hasTemporaryLocks]);

    const buildRowActions = (emp: RecentEmployee, lockSecondsLeft: number): DropdownAction[] => [
        { label: 'View Details', icon: <Eye size={12} />, onClick: () => onViewEmployee(emp) },
        ...(onUnlockEmployee && lockSecondsLeft > 0 ? [
            { label: 'Unlock Account', icon: <LockOpen size={12} />, onClick: () => onUnlockEmployee(emp), variant: 'success' as const },
        ] : []),
        ...(emp.accountStatus !== 'Archived' ? [
            { label: 'Edit', icon: <Pencil size={12} />, onClick: () => onEditEmployee(emp) },
            { label: 'Archive', icon: <Archive size={12} />, onClick: () => onArchiveEmployee(emp), variant: 'warning' as const },
        ] : []),
    ];
    const displayPage = empPage;
    const displayTotalPages = empTotalPages;

    const handlePageChange = (page: number) => {
        onEmpPageChange(page, { search, role: filterRole, status: filterStatus });
    };

    useEffect(() => {
        onEmpPageChange(1, { search, role: filterRole, status: filterStatus });
    }, [search, filterRole, filterStatus]);

    const viewSwitcher = (
        <div className="view-toggle-group" style={{ height: 36, padding: 2 }}>
            <button
                type="button"
                title="Table View"
                onClick={() => setViewMode('table')}
                className={`view-toggle-btn ${viewMode === 'table' ? 'active' : ''}`}
                style={{ padding: '4px 10px', height: '100%' }}
            >
                <FileText size={13} /> Table
            </button>
            <button
                type="button"
                title="Cards Grid View"
                onClick={() => setViewMode('cards')}
                className={`view-toggle-btn ${viewMode === 'cards' ? 'active' : ''}`}
                style={{ padding: '4px 10px', height: '100%' }}
            >
                <LayoutDashboard size={13} /> Cards
            </button>
        </div>
    );

    // ── Shared table card wrapper ──────────────────────────────────────────────
    return (
        <div className="dashboard-content" style={{ gap: 12 }}>
            {/* ── Unified sub-tab nav ── */}
            <SubTabNav
                className="manage-emp-subtab-nav"
                tabs={[
                    { key: 'employees', label: 'All Employees', icon: <Users size={14} /> },
                    ...(performanceReviewContent ? [{ key: 'performance_reviews', label: 'Performance Reviews', icon: <Award size={14} /> }] : []),
                    { key: 'teams', label: 'Team Management', icon: <Users size={14} /> },
                    ...(roleContent ? [{ key: 'roles', label: 'Role Management', icon: <Shield size={14} /> }] : []),
                ]}
                activeTab={subTab}
                onTabChange={(key) => {
                    if (key === 'teams' && !teamContent && onNavigateToTeams) {
                        onNavigateToTeams();
                    } else {
                        setSubTab(key as EmployeeSubTab);
                    }
                }}
            />

            {/* ── All Employees ── */}
            {subTab === 'employees' && (
                viewMode === 'table' ? (
                    <DataTable
                        title="Employee List"
                        searchQuery={search}
                        onSearchChange={setSearch}
                        searchPlaceholder="Search by name or ID…"
                        filterElements={
                            <>
                                <Select value={filterRole} onChange={setFilterRole} placeholder="All Roles"
                                    options={rolesList.map(r => ({ value: r, label: r }))} />
                                <Select value={filterStatus} onChange={setFilterStatus} placeholder="All Statuses"
                                    options={[
                                        { value: 'Active', label: 'Active' },
                                        { value: 'Inactive', label: 'Inactive' },
                                        { value: 'Deactivated', label: 'Deactivated' },
                                        { value: 'Archived', label: 'Archived' }
                                    ]} />
                                {viewSwitcher}
                            </>
                        }
                        actionButton={{ label: 'Add Employee', icon: <Plus size={14} />, onClick: onAddEmployee }}
                        headers={['NAME', 'EMPLOYEE NO', 'ROLE', 'CONTACT', 'STATUS', 'ACTION']}
                        loading={displayLoading}
                        emptyMessage="No employees match your filters"
                        currentPage={displayPage}
                        totalPages={displayTotalPages}
                        onPageChange={handlePageChange}
                        totalRecords={displayEmployees.length}
                    >
                        {displayEmployees.map(emp => {
                            const name = getEmployeeDisplayName(emp) || 'Unknown';
                            const lockSecondsLeft = getTemporaryLockoutSecondsLeft(emp, lockNow);
                            return (
                                <tr key={emp.employeeNumber} onClick={() => onSelectEmployee(emp)} style={{ cursor: 'pointer' }}>
                                    <td>
                                        <div className="emp-name-cell">
                                            <div style={{ position: 'relative', display: 'inline-block', flexShrink: 0 }}>
                                                <div className="emp-avatar">{name.charAt(0).toUpperCase()}</div>
                                                <span style={{ position: 'absolute', bottom: 1, right: 1, width: 9, height: 9, borderRadius: '50%', background: emp.presenceStatus === 'Online' ? 'var(--status-active)' : 'var(--text-secondary)', border: '2px solid var(--bg-card)', display: 'block' }} title={emp.presenceStatus ?? 'Offline'} />
                                            </div>
                                            <span style={{ fontWeight: 600 }}>{name}</span>
                                        </div>
                                    </td>
                                    <td style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{emp.employeeNumber}</td>
                                    <td style={{ fontSize: 13 }}>{emp.role ? toDisplayRole(emp.role) : <span className="no-role">—</span>}</td>
                                    <td style={{ fontSize: 13 }}>{emp.contactNumber}</td>
                                    <td>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                            <StatusBadge status={emp.accountStatus || 'Active'} />
                                            {lockSecondsLeft > 0 && <TemporaryLockBadge secondsLeft={lockSecondsLeft} />}
                                        </div>
                                    </td>
                                    <td onClick={e => e.stopPropagation()}>
                                        <ActionsDropdown actions={buildRowActions(emp, lockSecondsLeft)} />
                                    </td>
                                </tr>
                            );
                        })}
                    </DataTable>
                ) : (
                    <div className="card table-card dashboard-emp-cards-section">
                        <div className="table-card-header">
                            <h3 className="table-card-title">Employee List</h3>
                        </div>
                        {/* Top Filters Row matching DataTable */}
                        <div className="table-card-controls" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', flex: 1, minWidth: 280 }}>
                                <div style={{ width: 240, maxWidth: '100%' }}>
                                    <SearchBar value={search} onChange={setSearch} placeholder="Search by name or ID…" />
                                </div>
                                <Select
                                    value={filterRole}
                                    onChange={setFilterRole}
                                    placeholder="All Roles"
                                    options={rolesList.map(r => ({ value: r, label: r }))}
                                />
                                <Select
                                    value={filterStatus}
                                    onChange={setFilterStatus}
                                    placeholder="All Statuses"
                                    options={[
                                        { value: 'Active', label: 'Active' },
                                        { value: 'Inactive', label: 'Inactive' },
                                        { value: 'Deactivated', label: 'Deactivated' },
                                        { value: 'Archived', label: 'Archived' }
                                    ]}
                                />
                                {viewSwitcher}
                            </div>
                            <ActionButton icon={<Plus size={14} />} onClick={onAddEmployee}>
                                Add Employee
                            </ActionButton>
                        </div>

                        <div style={{ padding: '16px 20px' }}>
                        {displayLoading ? (
                            <div style={{ padding: 36 }}>
                                <EmptyState icon={<Loader2 size={24} className="spin" />} message="Loading employees..." />
                            </div>
                        ) : displayEmployees.length === 0 ? (
                            <div style={{ padding: 36 }}>
                                <EmptyState message="No employees match your filters" />
                            </div>
                        ) : (
                            <div className="manage-emp-cards-grid">
                                {displayEmployees.map(emp => {
                                    const name = getEmployeeDisplayName(emp) || 'Unknown';
                                    const lockSecondsLeft = getTemporaryLockoutSecondsLeft(emp, lockNow);
                                    return (
                                        <div
                                            key={emp.employeeNumber}
                                            className="manage-emp-card"
                                            onClick={() => onSelectEmployee(emp)}
                                        >
                                            <div className="manage-emp-card-header">
                                                <div style={{ position: 'relative', flexShrink: 0 }}>
                                                    <div className="emp-avatar">{name.charAt(0).toUpperCase()}</div>
                                                    <span
                                                        style={{
                                                            position: 'absolute',
                                                            bottom: 0,
                                                            right: 0,
                                                            width: 9,
                                                            height: 9,
                                                            borderRadius: '50%',
                                                            background: emp.presenceStatus === 'Online' ? 'var(--status-active, #059669)' : 'var(--text-secondary, #64748b)',
                                                            border: '2px solid var(--bg-card, #ffffff)',
                                                            display: 'block',
                                                        }}
                                                        title={emp.presenceStatus ?? 'Offline'}
                                                    />
                                                </div>
                                                <div style={{ flex: 1, minWidth: 0 }}>
                                                    <h4 style={{ margin: 0, fontSize: 14, fontWeight: 700, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                                        {name}
                                                    </h4>
                                                    <span style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 500 }}>
                                                        {emp.employeeNumber}
                                                    </span>
                                                </div>
                                                <div onClick={e => e.stopPropagation()}>
                                                    <ActionsDropdown actions={buildRowActions(emp, lockSecondsLeft)} />
                                                </div>
                                            </div>

                                            <div className="manage-emp-card-badges">
                                                <RoleBadge role={emp.role ? toDisplayRole(emp.role) : undefined} size="sm" />
                                                <StatusBadge status={emp.accountStatus || 'Active'} size="sm" />
                                                {lockSecondsLeft > 0 && <TemporaryLockBadge secondsLeft={lockSecondsLeft} />}
                                            </div>

                                            <div className="manage-emp-card-info">
                                                {emp.contactNumber && (
                                                    <div className="manage-emp-card-info-item">
                                                        <Phone size={12} />
                                                        <span>{emp.contactNumber}</span>
                                                    </div>
                                                )}
                                                {emp.email && (
                                                    <div className="manage-emp-card-info-item">
                                                        <Mail size={12} />
                                                        <span title={emp.email}>{emp.email}</span>
                                                    </div>
                                                )}
                                                {emp.departmentName && (
                                                    <div className="manage-emp-card-info-item">
                                                        <Shield size={12} />
                                                        <span>{emp.departmentName}</span>
                                                    </div>
                                                )}
                                            </div>

                                            <div className="manage-emp-card-actions" onClick={e => e.stopPropagation()}>
                                                <button
                                                    type="button"
                                                    className="btn btn-outline btn-sm"
                                                    style={{ flex: 1, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, fontSize: 12 }}
                                                    onClick={() => onViewEmployee(emp)}
                                                >
                                                    <Eye size={13} /> Details
                                                </button>
                                                <button
                                                    type="button"
                                                    className="btn btn-primary btn-sm"
                                                    style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, fontSize: 12, padding: '0 12px' }}
                                                    onClick={() => onEditEmployee(emp)}
                                                >
                                                    <Pencil size={13} /> Edit
                                                </button>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                        </div>

                        <div className="table-card-pagination-bar">
                            <Pagination
                                currentPage={displayPage}
                                totalPages={displayTotalPages}
                                onPageChange={handlePageChange}
                            />
                        </div>
                    </div>
                )
            )}


            {/* ── Performance Reviews ── */}
            {subTab === 'performance_reviews' && performanceReviewContent}

            {/* ── Team Management ── */}
            {subTab === 'teams' && teamContent}

            {/* ── Role Management ── */}
            {subTab === 'roles' && roleContent}

        </div>
    );
}

// ─── Profile Tab ──────────────────────────────────────────────────────────────

function ProfileTab({ onProfileUpdate }: { onProfileUpdate?: (fullName: string) => void }) {
    const employeeId = getTabAuthItem('employeeId') ?? '';
    const storedFirstName = getTabAuthItem('firstName') ?? '';
    const storedMiddleName = getTabAuthItem('middleName') ?? '';
    const storedLastName = getTabAuthItem('lastName') ?? '';
    const storedSuffix = getTabAuthItem('suffix') ?? '';
    const legacyName = getTabAuthItem('employeeName') ?? '';
    const employeeContact = getTabAuthItem('contactNumber') ?? '';
    const storedEmail = getTabAuthItem('email') ?? '';

    // ── Password Gate (now via ConfirmationModal) ──────────────────────────────
    const [confirmModal, setConfirmModal] = useState<ConfirmModalState>(CONFIRM_CLOSED);
    const [gatePassword, setGatePassword] = useState('');
    const [gateError, setGateError] = useState('');
    const [gateLoading, setGateLoading] = useState(false);
    const [showGatePassword, setShowGatePassword] = useState(false);

    const [editingProfile, setEditingProfile] = useState(false);
    const [profileForm, setProfileForm] = useState({
        firstName: storedFirstName,
        middleName: storedMiddleName,
        lastName: storedLastName,
        suffix: storedSuffix,
        contactNumber: employeeContact,
        email: storedEmail,
    });
    const [validationErrors, setValidationErrors] = useState<Record<string, string>>({});
    const { success } = useToast();
    const [profileError, setProfileError] = useState('');
    const [profileSaving, setProfileSaving] = useState(false);
    // Requested email awaiting verification; the verified email above stays active until then
    const [pendingEmail, setPendingEmail] = useState(getTabAuthItem('pendingEmail') ?? '');
    const [accountUserId, setAccountUserId] = useState(getTabAuthItem('userId') ?? '');

    useEffect(() => {
        api.get('/api/Auth/me')
            .then(res => {
                const result = res.data;
                if (!result || !result.isSuccess || !result.data) return;
                const p = result.data;
                const contact = p.contactNumber ?? '';
                const email = p.email ?? '';
                if (p.id) setAccountUserId(String(p.id));
                setPendingEmail(p.pendingEmail ?? '');
                storeEmailState({ email, pendingEmail: p.pendingEmail });
                const firstName = p.firstName ?? '';
                const middleName = p.middleName ?? '';
                const lastName = p.lastName ?? '';
                const suffix = p.suffix ?? '';
                const fullName = buildDisplayName(firstName, middleName, lastName, suffix);

                setTabAuthItem('firstName', firstName);
                setTabAuthItem('middleName', middleName);
                setTabAuthItem('lastName', lastName);
                setTabAuthItem('suffix', suffix);
                setTabAuthItem('contactNumber', contact);
                setTabAuthItem('email', email);
                setTabAuthItem('employeeName', fullName);

                setProfileForm({
                    firstName,
                    middleName,
                    lastName,
                    suffix,
                    contactNumber: contact,
                    email,
                });

                if (onProfileUpdate) {
                    onProfileUpdate(fullName);
                }
            })
            .catch(err => console.error('Error fetching profile:', err));
    }, [onProfileUpdate]);

    const [editingPassword, setEditingPassword] = useState(false);
    const [pwForm, setPwForm] = useState({ current: '', next: '', confirm: '' });
    const [pwError, setPwError] = useState('');
    const [pwSaving, setPwSaving] = useState(false);
    const [showCurrent, setShowCurrent] = useState(false);
    const [showNext, setShowNext] = useState(false);
    const [showConfirm, setShowConfirm] = useState(false);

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

    const requestEditProfile = () => {
        setEditingProfile(true);
        ['firstName', 'middleName', 'lastName', 'email', 'contactNumber'].forEach(k => validateField(k, (profileForm as any)[k]));
    };

    // ── Profile Save → password gate via ConfirmationModal ────────────────────
    const handleProfileSave = () => {
        if (!profileForm.firstName.trim() || !/^[A-Za-z\s]{1,50}$/.test(profileForm.firstName.trim())) { setProfileError('Given Name must contain letters only and be up to 50 characters.'); return; }
        if (profileForm.middleName?.trim() && !/^[A-Za-z\s]{1,50}$/.test(profileForm.middleName.trim())) { setProfileError('Middle Name must contain letters only and be up to 50 characters.'); return; }
        if (!profileForm.lastName.trim() || !/^[A-Za-z\s]{1,50}$/.test(profileForm.lastName.trim())) { setProfileError('Last Name must contain letters only and be up to 50 characters.'); return; }
        const email = profileForm.email.trim();
        if (!email || email.length < 12 || email.length > 64 || !/^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email)) { setProfileError('Enter a valid Email Address (12-64 characters, local-part@domain).'); return; }
        if (!profileForm.contactNumber.trim() || !/^[0-9]{11}$/.test(profileForm.contactNumber.trim())) { setProfileError('Contact Number must be exactly 11 digits.'); return; }
        setProfileError('');

        // Open password-gate confirmation modal
        setGatePassword('');
        setGateError('');
        setShowGatePassword(false);
        setConfirmModal({
            isOpen: true,
            variant: 'success',
            title: 'Confirm your identity',
            description: (
                <p style={{ margin: 0, fontSize: 13, color: 'var(--color-text-secondary)' }}>
                    Enter your password to save profile changes.
                </p>
            ),
            notice: 'For your security, identity verification is required before saving any profile changes.',
            confirmLabel: 'Verify & save',
            cancelLabel: 'Cancel',
            onConfirm: async () => {
                const pw = (document.getElementById('gate-pw-input') as HTMLInputElement)?.value ?? gatePassword;
                if (!pw) { setGateError('Please enter your password.'); return; }
                setGateLoading(true);
                setConfirmModal(prev => ({ ...prev, isLoading: true }));
                setGateError('');
                let passwordVerified = false;
                try {
                    const res = await api.post('/api/Auth/verify-password', { employeeID: employeeId, password: pw });
                    const verifyData = res.data;
                    if (!verifyData.isSuccess) { throw new Error(verifyData.message || verifyData.Message || 'Incorrect password. Please try again.'); }
                    setConfirmModal(CONFIRM_CLOSED);
                    // Verified — now save
                    passwordVerified = true;
                    setProfileSaving(true);
                    const fd = new FormData();
                    fd.append('firstName', profileForm.firstName.trim());
                    fd.append('middleName', profileForm.middleName.trim());
                    fd.append('lastName', profileForm.lastName.trim());
                    fd.append('suffix', profileForm.suffix.trim());
                    fd.append('contactNumber', profileForm.contactNumber.trim());
                    fd.append('email', profileForm.email.trim());
                    const saveRes = await api.uploadPut('/api/Profile/update-profile', fd);
                    // Server is the source of truth: email stays on the verified address while a change is pending
                    const saved = saveRes?.data?.data;
                    const savedEmail = saved?.email ?? profileForm.email.trim();
                    const emailNotice = emailChangeNotice(saved, { email: storedEmail, pendingEmail });
                    setTabAuthItem('firstName', profileForm.firstName.trim());
                    setTabAuthItem('middleName', profileForm.middleName.trim());
                    setTabAuthItem('lastName', profileForm.lastName.trim());
                    setTabAuthItem('suffix', profileForm.suffix.trim());
                    setTabAuthItem('contactNumber', profileForm.contactNumber.trim());
                    storeEmailState({ email: savedEmail, pendingEmail: saved ? saved.pendingEmail : pendingEmail });
                    if (saved) setPendingEmail(saved.pendingEmail ?? '');
                    setProfileForm(prev => ({ ...prev, email: savedEmail }));
                    const newFullName = buildDisplayName(profileForm.firstName, profileForm.middleName, profileForm.lastName, profileForm.suffix);
                    setTabAuthItem('employeeName', newFullName);
                    if (onProfileUpdate) {
                        onProfileUpdate(newFullName);
                    }
                    success(emailNotice ?? 'Profile updated successfully.');
                    setEditingProfile(false);
                } catch (err: any) {
                    const msg = err.response?.data?.message || err.response?.data?.Message || err.message || 'Incorrect password. Please try again.';
                    // The gate is closed once the password is verified, so a save error (e.g. email already in use) shows on the form
                    if (passwordVerified) setProfileError(msg);
                    else setGateError(msg);
                } finally {
                    setGateLoading(false);
                    setProfileSaving(false);
                }
            },
        });
    };

    const handleProfileChange = (key: keyof typeof profileForm) => (e: React.ChangeEvent<HTMLInputElement>) => {
        const val = e.target.value;
        setProfileForm(prev => ({ ...prev, [key]: val }));
        validateField(key, val);
        setProfileError('');
    };

    // ── Password Change ────────────────────────────────────────────────────────
    const handlePwChange = (key: keyof typeof pwForm) => (e: React.ChangeEvent<HTMLInputElement>) => {
        setPwForm(prev => ({ ...prev, [key]: e.target.value }));
        setPwError('');
    };

    const handlePwSave = () => {
        if (!pwForm.current) { setPwError('Current password is required.'); return; }
        if (pwForm.next.length < 6) { setPwError('New password must be at least 6 characters.'); return; }
        if (pwForm.next !== pwForm.confirm) { setPwError('Passwords do not match.'); return; }

        setConfirmModal({
            isOpen: true,
            variant: 'warning',
            title: 'Change your password?',
            description: 'You are about to update your login password. You will continue to be logged in after the change.',
            notice: 'Make sure you remember the new password before confirming.',
            confirmLabel: 'Update password',
            onConfirm: async () => {
                setPwSaving(true);
                try {
                    await api.patch('/api/Auth/change-password', { currentPassword: pwForm.current, newPassword: pwForm.next });
                    setEditingPassword(false);
                    setPwForm({ current: '', next: '', confirm: '' });
                    setConfirmModal(CONFIRM_CLOSED);
                    // Show success state via a new modal
                    setConfirmModal({
                        isOpen: true,
                        variant: 'success',
                        title: 'Password updated',
                        description: 'Your password has been changed successfully. Use your new password the next time you log in.',
                        confirmLabel: 'Got it',
                        cancelLabel: '',
                        onConfirm: () => setConfirmModal(CONFIRM_CLOSED),
                    });
                } catch (err: any) {
                    setPwError(err.message ?? 'Something went wrong.');
                    setConfirmModal(CONFIRM_CLOSED);
                } finally {
                    setPwSaving(false);
                }
            },
        });
    };

    const displayName = buildDisplayName(
        profileForm.firstName || storedFirstName,
        profileForm.middleName || storedMiddleName,
        profileForm.lastName || storedLastName,
        profileForm.suffix || storedSuffix
    ) || legacyName || 'Manager';
    const displayContact = profileForm.contactNumber || employeeContact;

    const avatarInitial = displayName.charAt(0).toUpperCase() || '?';

    return (
        <div className="dashboard-content">
            <div className="mgr-profile-grid">
                {/* ── Left Column: ID Card Profile + Account Overview ── */}
                <div className="mgr-profile-side-stack">
                    {/* ── ID Card Profile ── */}
                    <div className="card" style={{ overflow: 'hidden', padding: 0 }}>
                    <div className="mgr-profile-hero">
                        <div className="mgr-profile-avatar">{avatarInitial}</div>
                        <h2 className="mgr-profile-name">{displayName}</h2>
                        <div className="mgr-profile-badges">
                            <span className="mgr-profile-badge">MANAGER</span>
                            <span className="mgr-profile-badge">#{employeeId}</span>
                        </div>
                    </div>
                    <div className="mgr-profile-body">
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                            <h3 style={{ margin: 0, fontSize: 14, fontWeight: 700, color: 'var(--text-primary)' }}>Personal Information</h3>
                            {!editingProfile && (
                                <button className="btn mgr-profile-action-btn mgr-profile-action-btn--teal" onClick={requestEditProfile}>
                                    <Pencil size={13} /> Edit
                                </button>
                            )}
                        </div>
                        {editingProfile ? (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                                {profileError && <ErrorBanner message={profileError} />}
                                <div className="mgr-profile-info-grid">
                                    <div className="field"><label className="mgr-profile-field-label">First Name <span style={{ color: '#ef4444' }}>*</span></label><input type="text" className={`mgr-profile-input${validationErrors['firstName'] ? ' has-error' : ''}`} value={profileForm.firstName} onChange={handleProfileChange('firstName')} placeholder="First name" maxLength={50} />{validationErrors['firstName'] && <span style={{ color: '#ef4444', fontSize: 11, marginTop: 2 }}>{validationErrors['firstName']}</span>}</div>
                                    <div className="field"><label className="mgr-profile-field-label">Last Name <span style={{ color: '#ef4444' }}>*</span></label><input type="text" className={`mgr-profile-input${validationErrors['lastName'] ? ' has-error' : ''}`} value={profileForm.lastName} onChange={handleProfileChange('lastName')} placeholder="Last name" maxLength={50} />{validationErrors['lastName'] && <span style={{ color: '#ef4444', fontSize: 11, marginTop: 2 }}>{validationErrors['lastName']}</span>}</div>
                                    <div className="field"><label className="mgr-profile-field-label">Middle Name <span style={{ fontSize: 9, color: 'var(--tt)' }}>(opt)</span></label><input type="text" className="mgr-profile-input" value={profileForm.middleName} onChange={handleProfileChange('middleName')} placeholder="Middle name" maxLength={50} /></div>
                                    <div className="field"><label className="mgr-profile-field-label">Suffix <span style={{ fontSize: 9, color: 'var(--tt)' }}>(opt)</span></label><input type="text" className="mgr-profile-input" value={profileForm.suffix} onChange={handleProfileChange('suffix')} placeholder="Jr., Sr., III" maxLength={10} /></div>
                                </div>
                                <div className="field"><label className="mgr-profile-field-label">Email <span style={{ color: '#ef4444' }}>*</span></label><input type="email" className={`mgr-profile-input${validationErrors['email'] ? ' has-error' : ''}`} value={profileForm.email} onChange={handleProfileChange('email')} placeholder="e.g. name@company.com" />{validationErrors['email'] && <span style={{ color: '#ef4444', fontSize: 11, marginTop: 2 }}>{validationErrors['email']}</span>}</div>
                                <div className="field"><label className="mgr-profile-field-label">Contact Number</label><input type="tel" className={`mgr-profile-input${validationErrors['contactNumber'] ? ' has-error' : ''}`} value={profileForm.contactNumber} onChange={handleProfileChange('contactNumber')} placeholder="e.g. 09170000000" />{validationErrors['contactNumber'] && <span style={{ color: '#ef4444', fontSize: 11, marginTop: 2 }}>{validationErrors['contactNumber']}</span>}</div>
                                <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 4 }}>
                                    <button className="btn btn-outline btn-sm" onClick={() => { setEditingProfile(false); setProfileError(''); setProfileForm({ firstName: storedFirstName, middleName: storedMiddleName, lastName: storedLastName, suffix: storedSuffix, contactNumber: employeeContact, email: storedEmail }); }} disabled={profileSaving}>Cancel</button>
                                    <button className="btn btn-primary btn-sm" onClick={handleProfileSave} disabled={profileSaving}>
                                        {profileSaving ? <><Loader2 size={13} className="spin" /> Saving…</> : <><Save size={13} /> Save Changes</>}
                                    </button>
                                </div>
                            </div>
                        ) : (
                            <div className="mgr-profile-info-grid">
                                {[
                                    { icon: <Hash size={13} />, label: 'Employee ID', value: employeeId },
                                    { icon: <UserCircle2 size={13} />, label: 'First Name', value: profileForm.firstName },
                                    { icon: <UserCircle2 size={13} />, label: 'Last Name', value: profileForm.lastName },
                                    { icon: <UserCircle2 size={13} />, label: 'Middle Name', value: profileForm.middleName || '—' },
                                    { icon: <Mail size={13} />, label: 'Email', value: profileForm.email || '—' },
                                    { icon: <Phone size={13} />, label: 'Contact', value: displayContact || '—' },
                                ].map(({ icon, label, value }) => (
                                    <div key={label} className="mgr-profile-info-tile">
                                        <div style={{ color: 'var(--teal, #00A99D)', flexShrink: 0, display: 'flex' }}>{icon}</div>
                                        <div style={{ minWidth: 0 }}>
                                            <div className="mgr-profile-info-label">{label}</div>
                                            <div className="mgr-profile-info-value" title={value || '—'}>{value || '—'}</div>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}
                        {pendingEmail && (
                            <PendingEmailNotice
                                userId={accountUserId}
                                pendingEmail={pendingEmail}
                                currentEmail={storedEmail}
                                onCancelled={() => {
                                    setPendingEmail('');
                                    storeEmailState({ pendingEmail: null });
                                }}
                            />
                        )}
                    </div>
                </div>

                    {/* ── Account Overview ── */}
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
                                    <div className="system-info"><span className="system-name">{name}</span><span className="system-detail">{detail}</span></div>
                                    <span className="mgr-status-pill mgr-status-pill--navy">Full Access</span>
                                </div>
                            ))}
                        </div>
                    </div>
                </div>

                {/* ── Right Column: Security ── */}
                <div className="mgr-profile-side-stack">
                    {/* ── Security Settings ── */}
                    <div className="card">
                        <div className="card-header-layout">
                            <h3>Security</h3>
                            {!editingPassword && (
                                <button className="btn mgr-profile-action-btn mgr-profile-action-btn--primary" onClick={() => setEditingPassword(true)}>
                                    <Lock size={13} /> Change Password
                                </button>
                            )}
                        </div>
                        {!editingPassword ? (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '4px 0' }}>
                                <div className="system-status-item" style={{ cursor: 'default' }}><div className="system-icon bg-success"><CheckCircle2 size={16} /></div><div className="system-info"><span className="system-name">Password</span><span className="system-detail">Last updated recently</span></div><span className="mgr-status-pill mgr-status-pill--success">Secure</span></div>
                                <div style={{ height: 1, background: 'var(--border, #e2e8f0)' }} />
                                <div className="system-status-item" style={{ cursor: 'default' }}><div className="system-icon bg-primary"><Shield size={16} /></div><div className="system-info"><span className="system-name">Role Permissions</span><span className="system-detail">Full system access granted</span></div><span className="mgr-status-pill mgr-status-pill--primary">Admin</span></div>
                                <div style={{ height: 1, background: 'var(--border, #e2e8f0)' }} />
                                <div className="system-status-item" style={{ cursor: 'default' }}><div className="system-icon bg-warning"><AlertCircle size={16} /></div><div className="system-info"><span className="system-name">Active Session</span><span className="system-detail">Logged in on this device</span></div><span className="mgr-status-pill mgr-status-pill--warning">Live</span></div>
                            </div>
                        ) : (
                            <div className="modal-form" style={{ padding: '4px 0 0' }}>
                                {pwError && <ErrorBanner message={pwError} />}
                                <div className="field" style={{ marginBottom: 12 }}><label className="mgr-profile-field-label">Current Password</label><div style={{ position: 'relative' }}><input type={showCurrent ? 'text' : 'password'} className="mgr-profile-input" style={{ paddingRight: 40 }} value={pwForm.current} onChange={handlePwChange('current')} placeholder="Enter current password" /><button type="button" onClick={() => setShowCurrent(p => !p)} style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--tt)', display: 'flex' }} tabIndex={-1}>{showCurrent ? <EyeOff size={15} /> : <Eye size={15} />}</button></div></div>
                                <div className="field" style={{ marginBottom: 12 }}><label className="mgr-profile-field-label">New Password</label><div style={{ position: 'relative' }}><input type={showNext ? 'text' : 'password'} className="mgr-profile-input" style={{ paddingRight: 40 }} value={pwForm.next} onChange={handlePwChange('next')} placeholder="At least 6 characters" /><button type="button" onClick={() => setShowNext(p => !p)} style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--tt)', display: 'flex' }} tabIndex={-1}>{showNext ? <EyeOff size={15} /> : <Eye size={15} />}</button></div></div>
                                <div className="field" style={{ marginBottom: 12 }}><label className="mgr-profile-field-label">Confirm New Password</label><div style={{ position: 'relative' }}><input type={showConfirm ? 'text' : 'password'} className="mgr-profile-input" style={{ paddingRight: 40 }} value={pwForm.confirm} onChange={handlePwChange('confirm')} placeholder="Re-enter new password" /><button type="button" onClick={() => setShowConfirm(p => !p)} style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--tt)', display: 'flex' }} tabIndex={-1}>{showConfirm ? <EyeOff size={15} /> : <Eye size={15} />}</button></div></div>
                                <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 8 }}>
                                    <button className="btn btn-outline btn-sm" onClick={() => { setEditingPassword(false); setPwError(''); setPwForm({ current: '', next: '', confirm: '' }); }} disabled={pwSaving}>Cancel</button>
                                    <button className="btn btn-primary btn-sm" onClick={handlePwSave} disabled={pwSaving}>
                                        {pwSaving ? <><Loader2 size={13} className="spin" /> Saving…</> : <><Save size={13} /> Update Password</>}
                                    </button>
                                </div>
                            </div>
                        )}
                        <AuthenticatorSetupCard />
                        <TrustedDevicesCard />
                    </div>
                </div>
            </div>

            {/* ── Profile/Password Confirmation Modal ── */}
            <ConfirmationModal
                isOpen={confirmModal.isOpen}
                variant={confirmModal.variant}
                title={confirmModal.title}
                description={confirmModal.description}
                notice={confirmModal.notice}
                confirmLabel={confirmModal.confirmLabel}
                cancelLabel={confirmModal.cancelLabel}
                isLoading={confirmModal.isLoading || gateLoading || pwSaving}
                extraContent={confirmModal.isOpen && confirmModal.title === 'Confirm your identity' ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                        <div style={{ position: 'relative' }}>
                            <input
                                id="gate-pw-input"
                                type={showGatePassword ? 'text' : 'password'}
                                placeholder="Enter your current password"
                                style={{ width: '100%', paddingRight: 40, boxSizing: 'border-box', height: 38, borderRadius: 8, border: `1.5px solid ${gateError ? '#dc2626' : '#e2e8f0'}`, padding: '0 40px 0 12px', fontSize: 13, outline: 'none' }}
                                autoFocus
                                onChange={e => { setGatePassword(e.target.value); setGateError(''); }}
                                onKeyDown={e => {
                                    if (e.key === 'Enter') {
                                        const btn = document.getElementById('gate-confirm-btn');
                                        btn?.click();
                                    }
                                }}
                            />
                            <button
                                type="button"
                                onClick={() => setShowGatePassword(p => !p)}
                                style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', color: '#94a3b8', display: 'flex', alignItems: 'center' }}
                                tabIndex={-1}
                            >
                                {showGatePassword ? <EyeOff size={15} /> : <Eye size={15} />}
                            </button>
                        </div>
                        {gateError && (
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#dc2626' }}>
                                <AlertCircle size={12} />{gateError}
                            </div>
                        )}
                    </div>
                ) : undefined}
                onConfirm={confirmModal.onConfirm}
                onCancel={() => setConfirmModal(CONFIRM_CLOSED)}
            />
        </div>
    );
}



// ─── Government Records Tab ────────────────────────────────────────────────────

// [GovernmentRecordsTab — removed per system update]

// ─── Root Dashboard ───────────────────────────────────────────────────────────

export default function Dashboard() {
    const navigate = useNavigate();
    const { success, error } = useToast();
    const [employeeName, setEmployeeName] = useState(() => {
        const storedFirst = getTabAuthItem('firstName') ?? '';
        const storedMiddle = getTabAuthItem('middleName') ?? '';
        const storedLast = getTabAuthItem('lastName') ?? '';
        const storedSuffix = getTabAuthItem('suffix') ?? '';
        return buildDisplayName(storedFirst, storedMiddle, storedLast, storedSuffix) || getTabAuthItem('employeeName') || '';
    });
    const currentEmployeeId = getTabAuthItem('employeeId') || '';
    usePreventBackNav();

    const [activeTab, setActiveTab] = useState<NavTab>(() => {
        if (typeof window !== 'undefined' && window.location && window.location.search) {
            try {
                const params = new URLSearchParams(window.location.search);
                const tabParam = params.get('tab') as NavTab;
                if (tabParam && ['dashboard', 'employees', 'delivery', 'pre_delivery', 'finance', 'settings', 'roles', 'reports', 'announcements', 'notifications', 'sessions', 'activity_logs', 'tasks', 'team', 'profile', 'org-structure', 'biomarker'].includes(tabParam)) {
                    return tabParam === 'team' ? 'employees' : tabParam;
                }
            } catch {
                // Ignore
            }
        }
        return 'dashboard';
    });

    useEffect(() => {
        const handlePopState = () => {
            if (typeof window !== 'undefined' && window.location && window.location.search) {
                try {
                    const params = new URLSearchParams(window.location.search);
                    const tabParam = params.get('tab') as NavTab;
                    if (tabParam && ['dashboard', 'employees', 'delivery', 'pre_delivery', 'finance', 'settings', 'roles', 'reports', 'announcements', 'notifications', 'sessions', 'activity_logs', 'tasks', 'team', 'profile', 'org-structure', 'biomarker'].includes(tabParam)) {
                        if (tabParam === 'team') {
                            setEmpSubTab('teams');
                            setActiveTab('employees');
                        } else {
                            setActiveTab(tabParam);
                        }
                    }
                } catch {
                    // Ignore
                }
            }
        };
        window.addEventListener('popstate', handlePopState);
        return () => window.removeEventListener('popstate', handlePopState);
    }, []);

    // Close any open task detail/edit panels when navigating via the sidebar
    // so they don't linger over a different page.
    const handleNavChange = useCallback((tab: NavTab) => {
        if (tab === 'team') {
            setEmpSubTab('teams');
            tab = 'employees';
        }
        setActiveTab(tab);
        setTmDetailTask(null);
        setTmEditingTask(null);
        if (typeof window !== 'undefined' && window.history) {
            try {
                const url = new URL(window.location.href);
                if (tab === 'dashboard') {
                    url.searchParams.delete('tab');
                } else {
                    url.searchParams.set('tab', tab);
                }
                url.searchParams.delete('employeeId');
                window.history.pushState({}, '', url.toString());
            } catch {
                // Ignore
            }
        }
    }, []);
    const [taskSubTab, setTaskSubTab] = useState<'list' | 'summary' | 'create' | 'templates'>('list');
    const [taskCreationIntegration, setTaskCreationIntegration] = useState<TaskCreationIntegrationContext | null>(null);
    const SIDEBAR_NAV_GROUPS = React.useMemo(() => [
        {
            label: null,
            items: [
                {
                    label: 'Task Allocation and Review System',
                    icon: 'ti ti-clipboard-list',
                    subItems: [
                        { label: 'Dashboard', onClick: () => handleNavChange('dashboard'), active: activeTab === 'dashboard' },
                        { label: 'Manage Employee', onClick: () => { setEmpSubTab('employees'); handleNavChange('employees'); }, active: activeTab === 'employees' },
                        { label: 'Task Management', onClick: () => { setTaskSubTab('list'); handleNavChange('tasks'); }, active: activeTab === 'tasks' },
                        { label: 'Reports', onClick: () => handleNavChange('reports'), active: activeTab === 'reports' },
                        { label: 'Organizational Structure', onClick: () => handleNavChange('org-structure'), active: activeTab === 'org-structure' },
                        { label: 'Activity Logs', onClick: () => handleNavChange('activity_logs'), active: activeTab === 'activity_logs' },
                        { label: 'Biomarker Scan', onClick: () => handleNavChange('biomarker'), active: activeTab === 'biomarker' },
                    ],
                },
                {
                    label: 'Delivery Management System',
                    icon: 'ti ti-truck-delivery',
                    subItems: [
                        { label: 'Delivery Summary', onClick: () => handleNavChange('delivery'), active: activeTab === 'delivery' },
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
                        { label: 'Announcements', onClick: () => handleNavChange('announcements'), active: activeTab === 'announcements' },
                        { label: 'Settings', onClick: () => handleNavChange('settings'), active: activeTab === 'settings' },
                        { label: 'Evaluation Templates', onClick: () => handleNavChange('evaluation_templates'), active: activeTab === 'evaluation_templates' },
                        { label: 'KPI Configuration', onClick: () => handleNavChange('kpi_configuration'), active: activeTab === 'kpi_configuration' },
                        { label: 'Notifications', onClick: () => handleNavChange('notifications'), active: activeTab === 'notifications' },
                        { label: 'Sessions', onClick: () => handleNavChange('sessions'), active: activeTab === 'sessions' },
                    ],
                },
            ],
        },
    ], [activeTab, taskSubTab, handleNavChange]);
    const [rolesList, setRolesList] = useState<string[]>(['Manager', 'Coordinator', 'Dispatcher', 'Encoder', 'Courier', 'Accountant']);
    const [showAddModal, setShowAddModal] = useState(false);
    const [selectedEmployee, setSelectedEmployee] = useState<RecentEmployee | null>(null);
    const [empModalEditMode, setEmpModalEditMode] = useState(false);
    const [archiveConfirmEmp, setarchiveConfirmEmp] = useState<RecentEmployee | null>(null);
    const [archiveSubmitting, setarchiveSubmitting] = useState(false);
    const [selectedPanelEmployee, setSelectedPanelEmployee] = useState<RecentEmployee | null>(null);
    const [detailPanelInitialSection, setDetailPanelInitialSection] = useState<'overview'>('overview');
    const [logoutConfirm, setLogoutConfirm] = useState(false);
    const [logoutLoading, setLogoutLoading] = useState(false);


    // ── Employees ──
    const [employees, setEmployees] = useState<RecentEmployee[]>([]);
    const [recentEmployees, setRecentEmployees] = useState<RecentEmployee[]>([]);
    const [empLoading, setEmpLoading] = useState(true);
    const [empPage, setEmpPage] = useState(1);
    const empPageRef = useRef(1);
    const empFiltersRef = useRef<{ search: string; role: string; status: string }>({ search: '', role: '', status: '' });
    const [empTotalPages, setEmpTotalPages] = useState(1);
    const [empSubTab, setEmpSubTab] = useState<'employees' | 'performance_reviews' | 'teams' | 'roles'>(() => {
        if (typeof window !== 'undefined' && window.location && window.location.search) {
            try {
                const params = new URLSearchParams(window.location.search);
                if (params.get('tab') === 'team') return 'teams';
                if (params.get('tab') === 'roles') return 'roles';
                if (params.get('tab') === 'performance_reviews') return 'performance_reviews';
            } catch {
                // Ignore
            }
        }
        return 'employees';
    });

    // ── Task Management ──
    const [tmTasks, setTmTasks] = useState<any[]>([]);
    const [tmTeamMembers, setTmTeamMembers] = useState<{ accountId: string; employeeName: string }[]>([]);
    const [tmLoading, setTmLoading] = useState(false);
    const [showNewTask, setShowNewTask] = useState(false);
    const [createdTaskSuccess, setCreatedTaskSuccess] = useState<any | null>(null);
    const [preDeliveryRefreshTrigger, setPreDeliveryRefreshTrigger] = useState(0);
    const refetchPendingOrders = useCallback(() => {
        setPreDeliveryRefreshTrigger(prev => prev + 1);
    }, []);
    // -- Task Management Sub-tab --
    const [tmDetailTask, setTmDetailTask] = useState<TaskViewTask | null>(null);
    const [tmEditingTask, setTmEditingTask] = useState<TaskViewTask | null>(null);
    const [tmTrackerTaskId, setTmTrackerTaskId] = useState<string | undefined>(undefined);
    const [tmTrackerWaybill, setTmTrackerWaybill] = useState<string | undefined>(undefined);
    interface WorkloadInfo {
        employeeName: string;
        accountId: string;
        availabilityStatus: string;
        isAvailable: boolean;
        workload: number;
        role: string;
        isRecommended: boolean;
        recommendationReason: string;
        departmentId?: string;
        department?: string;
        teamId?: string;
        teamName?: string;
    }

    interface ManagerTeamItem {
        id: string;
        name: string;
        departmentId?: string;
        departmentName?: string;
        memberIds?: string[];
        memberNames?: string[];
    }

    const [newTaskForm, setNewTaskForm] = useState({ title: '', description: '', priority: '', deadline: '', classification: '', isConfidential: false, assignmentScope: 'SingleEmployee', assignedDepartmentId: '', assignedTo: '', assignedUserIds: [] as string[], supportingEvidenceUrl: '' });
    const [newTaskErrors, setNewTaskErrors] = useState<Record<string, string>>({});
    const [newEnableDelivery, setNewEnableDelivery] = useState(false);

    const newTaskPriorityNum = newTaskForm.priority === 'Low' ? 0 : newTaskForm.priority === 'Medium' ? 1 : newTaskForm.priority === 'High' ? 2 : newTaskForm.priority === 'Urgent' ? 3 : undefined;
    const newTaskClassificationNum = newTaskForm.classification === 'SpecialTask' ? 1 : newTaskForm.classification === 'RoutineDailyTask' ? 0 : undefined;
    const aiNewTaskDescSuggest = useAiTextSuggestion({
        mode: 'description',
        sourceText: newTaskForm.title,
        classification: newTaskClassificationNum,
        priority: newTaskPriorityNum,
        isDelivery: newEnableDelivery,
    });
    const aiNewTaskTitleSuggest = useAiTextSuggestion({
        mode: 'title',
        sourceText: newTaskForm.description,
        classification: newTaskClassificationNum,
        priority: newTaskPriorityNum,
        isDelivery: newEnableDelivery,
    });
    // Stable callbacks: the hooks live at the dashboard root, so clear them explicitly when the modal closes.
    const { reset: resetNewTaskDescAi } = aiNewTaskDescSuggest;
    const { reset: resetNewTaskTitleAi } = aiNewTaskTitleSuggest;
    const [newDeliveryForm, setNewDeliveryForm] = useState<{
        recipientName: string;
        recipientContact: string;
        deliveryAddress: string;
        area: string;
        senderAddress: string;
        packageDescription: string;
        courierEmployeeId: string;
        courierFullName?: string;
        specialInstructions: string;
        dmsOrderId?: number;
        dmsWaybillNo?: string;
        dmsStatus?: string;
        taskType?: string;
        packageType?: string;
        weight?: string;
        itemCount?: number;
    }>({
        recipientName: '',
        recipientContact: '',
        deliveryAddress: '',
        area: '',
        senderAddress: '',
        packageDescription: '',
        courierEmployeeId: '',
        courierFullName: '',
        specialInstructions: '',
        taskType: '',
        packageType: '',
        weight: '',
        itemCount: undefined,
        dmsOrderId: undefined,
        dmsWaybillNo: undefined,
    });
    const [newTaskSubmitting, setNewTaskSubmitting] = useState(false);
    const [newTaskApiError, setNewTaskApiError] = useState('');
    const [editForm, setEditForm] = useState({ title: '', description: '', priority: '', deadline: '', classification: '', isConfidential: false, assignmentScope: 'SingleEmployee', assignedDepartmentId: '', assignedTo: '', assignedUserIds: [] as string[], supportingEvidenceUrl: '' });
    const [editErrors, setEditErrors] = useState<Record<string, string>>({});
    const [editSubmitting, setEditSubmitting] = useState(false);
    const [editApiError, setEditApiError] = useState('');
    const [departments, setDepartments] = useState<{ id: string; name: string }[]>([]);
    const [managerTeams, setManagerTeams] = useState<ManagerTeamItem[]>([]);
    const [newTaskFilterDeptId, setNewTaskFilterDeptId] = useState('');
    const [newTaskFilterTeamId, setNewTaskFilterTeamId] = useState('');
    const [editTaskFilterDeptId, setEditTaskFilterDeptId] = useState('');
    const [editTaskFilterTeamId, setEditTaskFilterTeamId] = useState('');
    const [newTaskEligibleEmployees, setNewTaskEligibleEmployees] = useState<WorkloadInfo[]>([]);
    const [editEligibleEmployees, setEditEligibleEmployees] = useState<WorkloadInfo[]>([]);
    const [newTaskRecommendation, setNewTaskRecommendation] = useState<{ employeeName: string; accountId: string; availabilityStatus: string; workload: number; reason: string; rank?: number } | null>(null);
    const [newTaskSuitabilityRanks, setNewTaskSuitabilityRanks] = useState<Record<string, { rank?: number; rationale?: string; score: number }>>({});
    const [newTaskEvaluatingSuitability, setNewTaskEvaluatingSuitability] = useState(false);
    const [editTaskRecommendation, setEditTaskRecommendation] = useState<{ employeeName: string; accountId: string; availabilityStatus: string; workload: number; reason: string } | null>(null);
    const [newTaskSingleSearch, setNewTaskSingleSearch] = useState('');
    const [newTaskTeamSearch, setNewTaskTeamSearch] = useState('');
    const [newTaskSupportingEvidence, setNewTaskSupportingEvidence] = useState<File[]>([]);
    const newTaskFileRef = useRef<HTMLInputElement>(null);
    const [editTaskSingleSearch, setEditTaskSingleSearch] = useState('');
    const [editTaskTeamSearch, setEditTaskTeamSearch] = useState('');
    const [editTaskSupportingEvidence, setEditTaskSupportingEvidence] = useState<File[]>([]);
    const editTaskFileRef = useRef<HTMLInputElement>(null);
    const PRIORITY_LABELS: Record<number, string> = { 0: 'Low', 1: 'Medium', 2: 'High', 3: 'Urgent' };
    const PRIORITY_NUM_FROM_LABEL: Record<string, number> = { Low: 0, Medium: 1, High: 2, Urgent: 3 };
    const STATUS_LABELS: Record<number, string> = { 0: 'Not Started', 1: 'In Progress', 2: 'Done/Pending Review', 3: 'Completed', 4: 'On Hold', 5: 'Cancelled' };

    const getPriorityDeadlineRange = (priority: string) => {
        const now = new Date();
        const pad = (n: number) => String(n).padStart(2, '0');
        const fmt = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
        const minStr = fmt(now);

        if (priority === 'Urgent') {
            const urgentDate = new Date(now.getTime() + 24 * 60 * 60 * 1000);
            return { min: fmt(urgentDate), max: fmt(urgentDate), maxLabel: '24 Hours (SLA Locked)' };
        }
        if (priority === 'High') {
            const maxDate = new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000);
            return { min: minStr, max: fmt(maxDate), maxLabel: '1–2 Days Max from today' };
        }
        if (priority === 'Medium') {
            const maxDate = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
            return { min: minStr, max: fmt(maxDate), maxLabel: '1 Week Max (7 Days)' };
        }
        return { min: minStr, max: undefined, maxLabel: 'Any Future Date' };
    };

    const getQuickPickOptions = (priority: string) => {
        const now = new Date();
        const pad = (n: number) => String(n).padStart(2, '0');
        const fmt = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

        if (priority === 'High') {
            return [
                { label: '+1 Day (24h)', value: fmt(new Date(now.getTime() + 24 * 60 * 60 * 1000)) },
                { label: '+2 Days (48h)', value: fmt(new Date(now.getTime() + 48 * 60 * 60 * 1000)) },
            ];
        }
        if (priority === 'Medium') {
            return [
                { label: '+2 Days', value: fmt(new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000)) },
                { label: '+3 Days', value: fmt(new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000)) },
                { label: '+5 Days', value: fmt(new Date(now.getTime() + 5 * 24 * 60 * 60 * 1000)) },
                { label: '+1 Week (7 Days)', value: fmt(new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000)) },
            ];
        }
        if (priority === 'Low') {
            return [
                { label: '+3 Days', value: fmt(new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000)) },
                { label: '+1 Week', value: fmt(new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000)) },
                { label: '+2 Weeks', value: fmt(new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000)) },
                { label: '+1 Month', value: fmt(new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000)) },
            ];
        }
        return [];
    };

    const toLocalDateTimeInput = (iso: string | null | undefined): string => {
        if (!iso) return '';
        try {
            const d = new Date(iso);
            if (isNaN(d.getTime())) return '';
            const pad = (n: number) => String(n).padStart(2, '0');
            return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
        } catch { return ''; }
    };

    const mapManagerTaskToView = (t: any): TaskViewTask => {
        const statusVal = t.status;
        let mappedStatus: TaskViewTask['taskStatus'] = 'Not Started';
        if (typeof statusVal === 'number') {
            const STATUS_MAP: Record<number, TaskViewTask['taskStatus']> = {
                0: 'Not Started', 1: 'In Progress', 2: 'Done/Pending Review', 3: 'Completed', 4: 'On Hold', 5: 'Cancelled'
            };
            mappedStatus = STATUS_MAP[statusVal] ?? 'Not Started';
        } else if (typeof statusVal === 'string') {
            const sLower = statusVal.toLowerCase();
            if (sLower === 'cancelled' || sLower === 'canceled') mappedStatus = 'Cancelled';
            else if (sLower === 'onhold' || sLower === 'on hold') mappedStatus = 'On Hold';
            else if (sLower === 'completed' || sLower === 'done') mappedStatus = 'Completed';
            else if (sLower === 'inprogress' || sLower === 'in progress') mappedStatus = 'In Progress';
            else if (sLower === 'donependingreview' || sLower === 'pending admin review' || sLower === 'in review') mappedStatus = 'Done/Pending Review';
            else if (sLower === 'notstarted' || sLower === 'assigned' || sLower === 'to do') mappedStatus = 'Not Started';
        }
        const assignees = t.assignees ?? [];
        const firstAssignee = assignees[0];
        return {
            taskId: t.id ?? t.taskId ?? '',
            taskTitle: t.title ?? t.taskTitle ?? t.name ?? '',
            taskDescription: t.description ?? t.taskDescription ?? '',
            priority: normalizeCoordinatorPriority(t.priorityLevel ?? t.priority),
            dueAt: t.deadline ?? t.dueAt ?? t.dueDate ?? null,
            taskStatus: mappedStatus,
            cancellationReason: t.cancellationReason ?? t.CancellationReason ?? undefined,
            taskRemarks: t.remarks ?? t.taskRemarks ?? '',
            assignedEmployee: firstAssignee?.fullName ?? t.assignee?.name ?? t.assignedEmployee ?? 'Unassigned',
            createdByEmployee: t.createdByName ?? t.createdByEmployee ?? getTabAuthItem('employeeName') ?? 'Manager',
            assignedTo: firstAssignee?.userId ?? t.assignee?.id ?? t.assignedTo ?? '',
            assignees: assignees.map((a: any) => ({
                fullName: a.fullName ?? a.FullName ?? '',
                completionPercentage: a.completionPercentage ?? a.CompletionPercentage ?? 0,
            })),
            createdAt: t.createdAt ?? new Date().toISOString(),
            isConfidential: t.isConfidential ?? false,
            classification: t.classification === 1 || t.classification === 'special' ? 'special' : 'routine',
            isSLALocked: t.isSLALocked ?? false,
            assignmentScope: t.assignmentScope ?? t.AssignmentScope ?? 0,
            assignedDepartmentId: t.assignedDepartmentId ?? t.AssignedDepartmentId ?? '',
            assignedDepartmentName: t.assignedDepartmentName ?? t.AssignedDepartmentName ?? '',
            taskNumber: t.taskNumber ?? t.taskReferenceNumber ?? '',
            taskReferenceNumber: t.taskNumber ?? t.taskReferenceNumber ?? t.referenceNumber ?? '',
        };
    };

    const fetchManagerTasks = async (silent: boolean = false) => {
        if (!silent) setTmLoading(true);
        try {
            const res = await api.get('/api/Task', { pageNumber: 1, pageSize: 500 });
            const json = res.data;
            const raw = Array.isArray(json) ? json : (Array.isArray(json?.data?.items) ? json.data.items : (Array.isArray(json?.data) ? json.data : []));

            let createdEndorsements: Set<string>;
            try {
                createdEndorsements = new Set(JSON.parse(localStorage.getItem('stars_created_endorsements') || '[]'));
            } catch {
                createdEndorsements = new Set();
            }

            const filteredRaw = raw.filter((t: any) => {
                const title = t.title || t.taskTitle || '';
                const isEndorsement = title.includes('[FOMS Endorsement]') || title.includes('[Invoice Endorsement]');
                if (isEndorsement) {
                    const s = String(t.status || t.taskStatus || '').toLowerCase();
                    const isCompletedOrInProgress = s === 'completed' || s === 'done' || s === 'inprogress' || s === 'in progress' || t.status === 1 || t.status === 2 || t.status === 3;
                    const wasCreatedExplicitly = createdEndorsements.has(String(t.id || t.taskId)) || createdEndorsements.has(String(t.taskNumber || '')) || Array.from(createdEndorsements).some(id => title.includes(id));
                    if (!isCompletedOrInProgress && !wasCreatedExplicitly) {
                        return false;
                    }
                }
                return true;
            });

            const mappedTasks = filteredRaw.map((t: any) => {
                let statusVal: TMTask['status'] = 'Backlog';
                const s = t.status;
                if (typeof s === 'number') {
                    const map: Record<number, TMTask['status']> = {
                        0: 'To do', 1: 'In progress', 2: 'In review', 3: 'Completed', 4: 'On hold', 5: 'Cancelled'
                    };
                    statusVal = map[s] || 'Backlog';
                } else if (typeof s === 'string') {
                    const sLower = s.toLowerCase();
                    if (sLower === 'cancelled' || sLower === 'canceled') statusVal = 'Cancelled';
                    else if (sLower === 'onhold' || sLower === 'on hold') statusVal = 'On hold';
                    else if (sLower === 'completed' || sLower === 'done') statusVal = 'Completed';
                    else if (sLower === 'inprogress' || sLower === 'in progress') statusVal = 'In progress';
                    else if (sLower === 'donependingreview' || sLower === 'pending admin review' || sLower === 'in review') statusVal = 'In review';
                    else if (sLower === 'notstarted' || sLower === 'assigned' || sLower === 'to do') statusVal = 'To do';
                }
                const rawAssignees: { id: string; name: string }[] = Array.isArray(t.assignees)
                    ? t.assignees.map((a: any) => ({
                        id: String(a.userId ?? a.UserId ?? a.id ?? a.accountId ?? ''),
                        name: (a.fullName ?? a.FullName ?? a.employeeName ?? a.name ?? '').trim(),
                    })).filter((a: any) => a.id || a.name)
                    : [];
                const firstAssignee = rawAssignees.length > 0 ? rawAssignees[0] : (t.assignedTo || t.assignedEmployee ? {
                    id: String(t.assignedTo ?? ''),
                    name: (t.assignedEmployee ?? '').trim()
                } : undefined);
                return {
                    id: t.id ?? t.taskId,
                    name: t.title ?? t.taskTitle ?? '',
                    taskNumber: t.taskNumber ?? t.taskReferenceNumber ?? '',
                    referenceNumber: t.taskNumber ?? t.taskReferenceNumber ?? '',
                    classification: t.classification === 1 || t.Classification === 1 ? 'special' : 'routine',
                    project: t.taskCategory ?? (t.classification === 1 ? 'SpecialTask' : ''),
                    assignee: firstAssignee,
                    assignees: rawAssignees,
                    departmentName: t.assignedDepartmentName ?? t.AssignedDepartmentName ?? t.departmentName ?? t.DepartmentName ?? undefined,
                    teamName: t.assignedTeamName ?? t.AssignedTeamName ?? t.teamName ?? t.TeamName ?? undefined,
                    priority: normalizeCoordinatorPriority(t.priorityLevel ?? t.priority),
                    status: statusVal,
                    dueDate: t.deadline ?? t.dueAt ?? undefined,
                    progress: statusVal === 'Done' ? 100 : statusVal === 'In progress' ? 50 : statusVal === 'In review' ? 80 : statusVal === 'To do' ? 10 : 0,
                    isArchived: false,
                    isDeleted: statusVal === 'Cancelled',
                    isConfidential: t.isConfidential ?? false,
                    isSLALocked: t.isSLALocked ?? false,
                    assignmentScope: t.assignmentScope ?? t.AssignmentScope ?? 0,
                };
            });
            setTmTasks(mappedTasks.length > 0 ? mappedTasks : getLocalMockTasks());
        } catch { setTmTasks(getLocalMockTasks()); }
        if (!silent) setTmLoading(false);
    };

    const fetchManagerTeamMembers = async () => {
        try {
            const res = await api.get('/api/Task/assignable-users?pageNumber=1&pageSize=100');
            const body = res.data;
            let rawList: any[] = Array.isArray(body)
                ? body
                : (Array.isArray(body?.data?.items)
                    ? body.data.items
                    : (Array.isArray(body?.data?.data)
                        ? body.data.data
                        : (Array.isArray(body?.data) ? body.data : [])));

            if (rawList.length === 0) {
                try {
                    const fallbackRes = await api.get('/api/User?pageNumber=1&pageSize=100');
                    const fbBody = fallbackRes.data;
                    rawList = Array.isArray(fbBody?.data?.items)
                        ? fbBody.data.items
                        : (Array.isArray(fbBody?.data) ? fbBody.data : (Array.isArray(fbBody) ? fbBody : []));
                } catch {
                    // ignore fallback failure
                }
            }

            setTmTeamMembers(rawList.map((e: any) => ({
                accountId: String(e.userId ?? e.UserId ?? e.id ?? e.accountId ?? ''),
                employeeName: (e.fullName ?? e.FullName ?? e.employeeName ?? e.EmployeeName ?? e.name ?? '').trim(),
            })).filter(m => m.accountId && m.employeeName));
        } catch {
            setTmTeamMembers([]);
        }
    };

    useEffect(() => {
        fetchManagerTeamMembers();
    }, []);

    useEffect(() => {
        if (activeTab === 'tasks' || activeTab === 'team' || activeTab === 'employees') {
            fetchManagerTasks(tmTasks.length > 0);
            fetchManagerTeamMembers();
        } else if (activeTab === 'reports') {
            if (tmTasks.length === 0) fetchManagerTasks();
            if (tmTeamMembers.length === 0) fetchManagerTeamMembers();
        }
    }, [activeTab]);

    const managerTeamMembers: TeamMember[] = useMemo(() => {
        return tmTeamMembers.map(m => {
            const emp = employees.find(e => e.employeeName === m.employeeName) || recentEmployees.find(e => e.employeeName === m.employeeName);
            return {
                accountId: m.accountId,
                employeeName: m.employeeName,
                role: emp?.role || 'Staff',
                departmentId: emp?.departmentId,
                department: emp?.departmentName,
                presenceStatus: emp?.presenceStatus,
            };
        });
    }, [tmTeamMembers, employees, recentEmployees]);

    const managerAssignees = useMemo(() => {
        const map = new Map<string, string>();
        for (const m of tmTeamMembers) {
            if (m.accountId && m.employeeName) {
                map.set(m.accountId, m.employeeName);
            }
        }
        for (const t of tmTasks) {
            if (t.assignee?.id && t.assignee?.name) {
                if (!map.has(t.assignee.id)) {
                    map.set(t.assignee.id, t.assignee.name);
                }
            }
            if (Array.isArray(t.assignees)) {
                for (const a of t.assignees) {
                    if (a.id && a.name && !map.has(a.id)) {
                        map.set(a.id, a.name);
                    }
                }
            }
        }
        return Array.from(map.entries())
            .map(([accountId, employeeName]) => ({ accountId, employeeName }))
            .sort((a, b) => a.employeeName.localeCompare(b.employeeName));
    }, [tmTeamMembers, tmTasks]);

    useEffect(() => {
        api.get('/api/Department')
            .then(res => {
                const json = res.data;
                const items = json?.data?.items ?? (Array.isArray(json.data) ? json.data : []);
                if (json?.isSuccess && items.length > 0) {
                    setDepartments(items.map((d: any) => ({ id: d.id, name: d.name })));
                }
            })
            .catch(() => { });

        api.get('/api/Team?pageNumber=1&pageSize=100')
            .then(res => {
                const json = res.data;
                const items = json?.data?.items ?? (Array.isArray(json.data) ? json.data : []);
                if (json?.isSuccess && items.length > 0) {
                    setManagerTeams(items.map((t: any) => ({
                        id: t.id ?? t.teamId,
                        name: t.name ?? t.teamName,
                        departmentId: t.departmentId ?? t.department?.id,
                        departmentName: t.departmentName ?? t.department?.name,
                        memberIds: Array.isArray(t.members) ? t.members.map((m: any) => m.userId ?? m.id ?? m.accountId).filter(Boolean) : [],
                        memberNames: Array.isArray(t.members) ? t.members.map((m: any) => m.fullName ?? m.name ?? m.employeeName).filter(Boolean) : [],
                    })));
                }
            })
            .catch(() => { });
    }, []);

    const fetchAssignableEmployees = async (setter: (list: WorkloadInfo[]) => void, setRec: (r: any) => void) => {
        try {
            const res = await api.get('/api/Task/assignable-users?pageNumber=1&pageSize=50');
            const json = res.data;
            let list: any[] = json?.isSuccess && Array.isArray(json?.data?.items)
                ? json.data.items
                : (json?.isSuccess && Array.isArray(json?.data)
                    ? json.data
                    : (Array.isArray(json?.data?.data) ? json.data.data : (Array.isArray(json) ? json : [])));

            // If empty, fallback to users endpoint
            if (list.length === 0) {
                try {
                    const fallbackRes = await api.get('/api/User?pageNumber=1&pageSize=100');
                    const fbJson = fallbackRes.data;
                    const fbList: any[] = Array.isArray(fbJson?.data?.items) ? fbJson.data.items : (Array.isArray(fbJson?.data) ? fbJson.data : (Array.isArray(fbJson) ? fbJson : []));
                    if (fbList.length > 0) {
                        list = fbList;
                    }
                } catch {
                    // ignore fallback failure
                }
            }

            if (list.length > 0) {
                const mapped: WorkloadInfo[] = list.map((emp: any) => ({
                    employeeName: (emp.fullName ?? emp.FullName ?? emp.employeeName ?? emp.name ?? '').trim(),
                    accountId: emp.userId ?? emp.UserId ?? emp.id ?? emp.accountId ?? '',
                    availabilityStatus: typeof emp.availabilityStatus === 'object'
                        ? (emp.availabilityStatus?.status ?? 'Active')
                        : (emp.availabilityStatus ?? emp.AvailabilityStatus ?? emp.status ?? 'Active'),
                    isAvailable: typeof emp.availabilityStatus === 'object'
                        ? Boolean(emp.availabilityStatus?.isAvailable)
                        : (emp.isAvailable ?? emp.IsAvailable ?? (emp.availabilityStatus !== 'Offline' && emp.availabilityStatus !== 'On Leave')),
                    workload: typeof emp.workload === 'number' ? emp.workload : (emp.activeTaskCount ?? 0),
                    role: emp.role ?? emp.Role ?? '',
                    isRecommended: true,
                    recommendationReason: 'Available for assignment',
                    departmentId: emp.departmentId ? String(emp.departmentId) : (emp.DepartmentId ? String(emp.DepartmentId) : ''),
                    department: emp.department ?? emp.Department ?? emp.departmentName ?? emp.DepartmentName ?? '',
                    teamId: emp.teamId ? String(emp.teamId) : (emp.TeamId ? String(emp.TeamId) : ''),
                    teamName: emp.teamName ?? emp.TeamName ?? '',
                })).filter(e => e.accountId && e.employeeName);
                setter(mapped);
                const activeEmployees = mapped.filter(e => e.isAvailable);
                if (activeEmployees.length > 0) {
                    const best = activeEmployees.reduce((a, b) => a.workload <= b.workload ? a : b);
                    setRec({
                        employeeName: best.employeeName || 'Recommended Employee',
                        accountId: best.accountId,
                        availabilityStatus: best.availabilityStatus,
                        workload: best.workload,
                        reason: 'Available for assignment',
                    });
                }
            }
        } catch (err) {
            console.warn('[TaskForm] fetchAssignableEmployees error:', err);
            // Fallback attempt on error
            try {
                const fallbackRes = await api.get('/api/User?pageNumber=1&pageSize=100');
                const fbJson = fallbackRes.data;
                const fbList: any[] = Array.isArray(fbJson?.data?.items) ? fbJson.data.items : (Array.isArray(fbJson?.data) ? fbJson.data : (Array.isArray(fbJson) ? fbJson : []));
                if (fbList.length > 0) {
                    const mapped: WorkloadInfo[] = fbList.map((emp: any) => ({
                        employeeName: (emp.fullName ?? emp.name ?? '').trim(),
                        accountId: emp.id ?? emp.userId ?? '',
                        availabilityStatus: 'Active',
                        isAvailable: true,
                        workload: 0,
                        role: emp.role ?? '',
                        isRecommended: true,
                        recommendationReason: 'Active account',
                        departmentId: emp.departmentId ? String(emp.departmentId) : '',
                        department: emp.departmentName ?? '',
                        teamId: '',
                        teamName: '',
                    })).filter(e => e.accountId && e.employeeName);
                    setter(mapped);
                }
            } catch {
                // Ignore final fallback error
            }
        }
    };

    useEffect(() => { if (showNewTask) { fetchAssignableEmployees(setNewTaskEligibleEmployees, setNewTaskRecommendation); } }, [showNewTask]);
    useEffect(() => { if (tmEditingTask) { fetchAssignableEmployees(setEditEligibleEmployees, setEditTaskRecommendation); } }, [tmEditingTask]);

    const handleManagerTaskArchive = async (ids: string[]) => {
        for (const id of ids) {
            try {
                await api.patch(`/api/Task/${id}/archive`);
            } catch { /* ignore individual failures */ }
        }
        success(`${ids.length} task${ids.length !== 1 ? 's' : ''} archived.`);
        fetchManagerTasks();
    };

    const handleManagerTaskRestore = async (ids: string[]) => {
        for (const id of ids) {
            try {
                await api.patch(`/api/Task/${id}/restore`);
            } catch { /* ignore individual failures */ }
        }
        success(`${ids.length} task${ids.length !== 1 ? 's' : ''} restored.`);
        fetchManagerTasks();
    };

    const handleManagerTaskDelete = async (ids: string[]) => {
        for (const id of ids) {
            try {
                await api.delete(`/api/Task/${id}`);
            } catch { /* ignore individual failures */ }
        }
        success(`${ids.length} task${ids.length !== 1 ? 's' : ''} deleted.`);
        fetchManagerTasks();
    };

    const handleManagerTaskPushBack = async (taskId: string, remarks: string) => {
        try {
            await api.patch(`/api/Task/${taskId}/review`, { isApproved: false, remarks });
            success('Task returned for rework. The employee has been notified.');
            fetchManagerTasks();
        } catch (err: any) {
            error(err?.response?.data?.message || err?.message || 'Failed to return task for rework.');
        }
    };

    const handleManagerTaskMarkDone = async (ids: string[]) => {
        for (const id of ids) {
            try {
                const found = tmTasks.find(t => t.id === id);
                if (found && (found.status === 'In review' || found.status === 2)) {
                    await api.patch(`/api/Task/${id}/review`, { isApproved: true, remarks: null });
                } else {
                    await api.patch(`/api/Task/${id}/status`, { status: 3 });
                }
                syncDmsTaskCompleted(id).catch(() => { });
                if (found && ((found.name || '').includes('[FOMS Endorsement]') || (found as any).title?.includes('[FOMS Endorsement]'))) {
                    api.post(`/api/foms-integration/tasks/${id}/resend`, {}).catch(() => { });
                }
                window.dispatchEvent(new CustomEvent('stars:dms-task-updated', { detail: { taskId: id } }));
            } catch { /* ignore individual failures */ }
        }
        success(`${ids.length} task${ids.length !== 1 ? 's' : ''} marked done.`);
        fetchManagerTasks();
    };

    const mapMockToTaskView = (found: any): TaskViewTask => {
        const statusMap: Record<string, TaskViewTask['taskStatus']> = {
            'Backlog': 'Not Started',
            'To do': 'Not Started',
            'In progress': 'In Progress',
            'In review': 'Done/Pending Review',
            'Done': 'Completed',
            'Completed': 'Completed',
            'On hold': 'On Hold',
            'Cancelled': 'Cancelled',
        };
        const assignees = Array.isArray(found.assigneesWithProgress)
            ? found.assigneesWithProgress
            : (Array.isArray(found.assignees)
                ? found.assignees.map((a: any) => ({ fullName: a.name, completionPercentage: found.progress ?? 0 }))
                : undefined);
        return {
            taskId: found.id,
            taskTitle: found.name,
            taskDescription: found.taskDescription || '',
            taskRemarks: found.taskRemarks,
            priority: found.priority,
            dueAt: found.dueDate ?? null,
            taskStatus: statusMap[found.status] || 'In Progress',
            cancellationReason: found.cancellationReason ?? undefined,
            assignedEmployee: found.assignee?.name ?? 'Unassigned',
            createdByEmployee: found.createdByEmployee || getTabAuthItem('employeeName') || 'Manager',
            assignedTo: found.assignee?.id ?? '',
            createdAt: found.createdAt || new Date().toISOString(),
            assignmentScope: found.assignmentScope ?? found.AssignmentScope ?? 0,
            assignedDepartmentName: found.teamName || found.departmentName,
            taskNumber: found.taskNumber,
            taskReferenceNumber: found.referenceNumber,
            classification: found.classification,
            isConfidential: found.isConfidential,
            isSLALocked: found.isSLALocked,
            assignees,
        };
    };

    const handleManagerTaskView = (id: string) => {
        const found = tmTasks.find(t => t.id === id);
        if (found && import.meta.env.DEV && String(id).startsWith('mock-task-')) {
            setTmDetailTask(mapMockToTaskView(found));
            return;
        }
        // The list view flattens the task; reconstruct a TaskViewTask from the raw data
        // by re-fetching the full record so we get description, remarks, etc.
        api.get(`/api/Task/${id}`)
            .then(res => {
                const json = res.data;
                const raw = json?.data ?? json;
                if (raw) {
                    setTmDetailTask(mapManagerTaskToView(raw));
                } else if (found) {
                    setTmDetailTask(mapMockToTaskView(found));
                }
            })
            .catch(() => {
                if (found) setTmDetailTask(mapMockToTaskView(found));
            });
    };

    useEffect(() => {
        if (tmEditingTask) {
            setEditForm({
                title: tmEditingTask.taskTitle ?? '',
                description: tmEditingTask.taskDescription ?? '',
                priority: tmEditingTask.priority ?? '',
                deadline: toLocalDateTimeInput(tmEditingTask.dueAt),
                classification: tmEditingTask.classification ?? '',
                isConfidential: tmEditingTask.isConfidential ?? false,
                assignmentScope: (tmEditingTask.assignmentScope !== undefined ? ['SingleEmployee', 'Team', 'Department'][tmEditingTask.assignmentScope] : 'SingleEmployee') as string,
                assignedDepartmentId: tmEditingTask.assignedDepartmentId ?? '',
                assignedTo: '',
                assignedUserIds: [],
                supportingEvidenceUrl: '',
            });
            setEditErrors({});
            setEditApiError('');
        }
    }, [tmEditingTask]);

    useEffect(() => {
        if (!showNewTask) {
            setNewTaskForm({ title: '', description: '', priority: '', deadline: '', classification: '', isConfidential: false, assignmentScope: 'SingleEmployee', assignedDepartmentId: '', assignedTo: '', assignedUserIds: [], supportingEvidenceUrl: '' });
            setNewDeliveryForm({
                recipientName: '',
                recipientContact: '',
                deliveryAddress: '',
                area: '',
                senderAddress: '',
                packageDescription: '',
                courierEmployeeId: '',
                courierFullName: '',
                specialInstructions: '',
                dmsOrderId: undefined,
                dmsWaybillNo: undefined,
            });
            setNewEnableDelivery(false);
            setNewTaskErrors({});
            setNewTaskApiError('');
            setNewTaskEligibleEmployees([]);
            setNewTaskRecommendation(null);
            resetNewTaskDescAi();
            resetNewTaskTitleAi();
        }
    }, [showNewTask, resetNewTaskDescAi, resetNewTaskTitleAi]);

    const handleNavigateToCreateTaskWithIntegration = useCallback((ctx: TaskCreationIntegrationContext) => {
        setTaskCreationIntegration(ctx);
        setTaskSubTab('create');
        setShowNewTask(false);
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

        try {
            let coordinatorId: string | undefined;
            try {
                const res = await api.get('/api/Task/assignable-users?pageNumber=1&pageSize=100');
                const list = res.data?.data?.items || res.data?.data || (Array.isArray(res.data) ? res.data : []);
                const found = list.find((u: any) =>
                    (u.fullName || '').toLowerCase().includes('test coordinator') ||
                    (u.employeeNumber || '').toUpperCase() === 'CRD001' ||
                    ((u.firstName || '').toLowerCase() === 'test' && (u.lastName || '').toLowerCase().includes('coordinator'))
                ) || list.find((u: any) => (u.role || '').toLowerCase().includes('coordinator'));
                if (found) {
                    coordinatorId = found.userId || found.id;
                }
            } catch { }

            const taskPayload: any = {
                title: `[FOMS Endorsement] Invoice ${item.invoiceNumber} - ${item.clientName}`,
                description: `Deliver finalized invoice ${item.invoiceNumber} to client ${item.clientName} for official receiving endorsement and wet signature.\nAmount: ${amountStr}\n${item.billingDate ? `Billing Date: ${new Date(item.billingDate).toISOString().substring(0, 10)}\n` : ''}Due Date: ${item.dueDate ? new Date(item.dueDate).toISOString().substring(0, 10) : '30 days upon receipt'}\nAddress: ${item.clientAddress || 'Client Office Address'}\nContact: ${item.clientContactPerson || 'Client Finance Representative'}${item.clientContactNumber ? ` (${item.clientContactNumber})` : ''}\nEmail: ${item.clientEmail || 'N/A'}\nDocument: ${item.invoiceDocumentUrl || 'Attached in FOMS'}`,
                category: 'Financial Operations',
                classification: 0,
                assignmentScope: 0,
                priority: 'High',
                priorityLevel: 2,
                deadline: deadline ? new Date(deadline).toISOString() : new Date(Date.now() + 30 * 86400000).toISOString(),
                assignedUserIds: coordinatorId ? [coordinatorId] : [],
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
                }).catch(() => { });
            }

            success(`Operational task for Invoice ${item.invoiceNumber} created at STARS and assigned to Test Coordinator.`);
            fetchManagerTasks().catch(() => { });
        } catch (err: any) {
            error(err?.message || 'Failed to auto-create STARS task.');
        }
    };

    // -- Delete a task attachment --
    const handleManagerDeleteAttachment = async (attachmentId: string) => {
        try {
            await api.delete(`/api/attachments/${attachmentId}`);
            success('Attachment deleted.');
            setTmDetailTask(prev => prev ? { ...prev, attachmentCount: Math.max(0, (prev.attachmentCount ?? 0) - 1) } : prev);
            fetchManagerTasks();
        } catch (err: any) {
            error(err.response?.data?.message || err.response?.data?.Message || 'Failed to delete attachment.');
            throw err;
        }
    };

    const handleManagerCreateTask = async (e: React.FormEvent) => {
        e.preventDefault();
        const errs: Record<string, string> = {};
        const t = newTaskForm.title.trim();
        if (!t) errs.title = 'Title is required.';
        else if (t.length < 3) errs.title = 'Title must be at least 3 characters.';
        else if (t.length > 150) errs.title = 'Title must not exceed 150 characters.';
        const d = newTaskForm.description.trim();
        if (!d) errs.description = 'Description is required.';
        else if (d.length > 2000) errs.description = 'Description must not exceed 2,000 characters.';
        if (!newTaskForm.priority) errs.priority = 'Priority is required.';

        if (newTaskForm.priority !== 'Urgent') {
            if (!newTaskForm.deadline) {
                errs.deadline = 'Deadline is required.';
            } else if (!newEnableDelivery) {
                const selected = new Date(newTaskForm.deadline);
                const now = new Date();
                const todayStart = new Date(now);
                todayStart.setMinutes(todayStart.getMinutes() - 5);
                if (selected < todayStart) {
                    errs.deadline = 'Deadline cannot be in the past.';
                } else if (newTaskForm.priority === 'High') {
                    const maxHigh = new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000 + 300000);
                    if (selected > maxHigh) {
                        errs.deadline = 'For High priority, deadline must be 1 to 2 days only from current date.';
                    }
                } else if (newTaskForm.priority === 'Medium') {
                    const maxMed = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000 + 300000);
                    if (selected > maxMed) {
                        errs.deadline = 'For Medium priority, deadline must be within 1 week (7 days) from current date.';
                    }
                }
            }
        }

        if (!newTaskForm.assignmentScope) errs.assignmentScope = 'Assignment scope is required.';
        if (newTaskForm.assignmentScope === 'SingleEmployee' && !newTaskForm.assignedTo) errs.assignedTo = 'Please select an employee to assign.';
        if (newTaskForm.assignmentScope === 'Team' && newTaskForm.assignedUserIds.length === 0) errs.assignedUserIds = 'Please select at least one team member.';
        if (newTaskForm.assignmentScope === 'Department' && !newTaskForm.assignedDepartmentId) errs.assignedDepartmentId = 'Department is required for Department scope.';
        if (newEnableDelivery) {
            if (!newDeliveryForm.recipientName.trim()) errs.recipientName = 'Recipient Full Name is required for DMS Delivery.';
            if (!newDeliveryForm.recipientContact.trim()) errs.recipientContact = 'Recipient Contact Number is required for DMS Delivery.';
            if (!newDeliveryForm.deliveryAddress.trim()) errs.deliveryAddress = 'Delivery Destination Address is required for DMS Delivery.';
        }
        if (Object.keys(errs).length) { setNewTaskErrors(errs); return; }
        setNewTaskErrors({});

        const SCOPE_MAP: Record<string, number> = { SingleEmployee: 0, Team: 1, Department: 2 };
        const scopeNum = SCOPE_MAP[newTaskForm.assignmentScope] ?? 0;

        setNewTaskSubmitting(true);
        setNewTaskApiError('');
        try {
            const userIds = scopeNum === 0
                ? (newTaskForm.assignedTo ? [newTaskForm.assignedTo] : [])
                : scopeNum === 1
                    ? newTaskForm.assignedUserIds
                    : [];
            const createPayload: Record<string, any> = {
                title: t,
                description: d,
                priorityLevel: PRIORITY_NUM_FROM_LABEL[newTaskForm.priority] ?? 1,
                classification: 0,
                assignmentScope: scopeNum,
                isConfidential: newTaskForm.isConfidential,
                assignedUserIds: userIds.length > 0 ? userIds : undefined,
                assignedDepartmentId: scopeNum === 2 ? newTaskForm.assignedDepartmentId || undefined : undefined,
            };
            if (newTaskForm.priority !== 'Urgent') {
                createPayload.deadline = new Date(newTaskForm.deadline).toISOString();
            }
            const res = await api.post('/api/Task', createPayload);
            const created = res.data;
            const taskId = created?.data?.id ?? created?.id ?? created?.data?.Id;
            const createdTitle = created?.data?.title ?? created?.title ?? created?.data?.Title ?? t;

            // Save DMS Delivery Details if enabled
            if (taskId && newEnableDelivery) {
                try {
                    await api.put(`/api/dms-integration/tasks/${taskId}/delivery-details`, {
                        recipientName: newDeliveryForm.recipientName.trim(),
                        recipientContact: newDeliveryForm.recipientContact.trim(),
                        deliveryAddress: newDeliveryForm.deliveryAddress.trim(),
                        area: newDeliveryForm.area?.trim() || '',
                        senderAddress: newDeliveryForm.senderAddress?.trim() || null,
                        packageDescription: newDeliveryForm.packageDescription?.trim() || t,
                        specialInstructions: newDeliveryForm.specialInstructions?.trim() || null,
                        courierEmployeeId: newDeliveryForm.courierEmployeeId?.trim() || null,
                        courierFullName: (newDeliveryForm as any).courierFullName?.trim() || null,
                        dmsOrderId: (newDeliveryForm as any).dmsOrderId,
                        dmsWaybillNo: (newDeliveryForm as any).dmsWaybillNo || null,
                        dmsStatus: (newDeliveryForm as any).dmsStatus || null,
                        taskType: (newDeliveryForm as any).taskType || null,
                        packageType: (newDeliveryForm as any).packageType || null,
                        weight: (newDeliveryForm as any).weight || null,
                        itemCount: (newDeliveryForm as any).itemCount != null ? Number((newDeliveryForm as any).itemCount) : null,
                    });
                } catch (delErr) {
                    console.error('Failed to attach DMS delivery details to task:', delErr);
                }
                const dmsOrderIdVal = (newDeliveryForm as any).dmsOrderId;
                const dmsWaybillVal = (newDeliveryForm as any).dmsWaybillNo;
                if (dmsOrderIdVal || dmsWaybillVal) {
                    recordCreatedDmsOrder(dmsOrderIdVal, dmsWaybillVal);
                    window.dispatchEvent(new CustomEvent('stars:dms-task-created', {
                        detail: { orderId: dmsOrderIdVal, waybillNo: dmsWaybillVal, taskId }
                    }));
                }
            }

            // Link FOMS invoice endorsement if task was created from endorsement
            if (taskId && t.includes('[FOMS Endorsement]')) {
                try {
                    const invMatch = t.match(/\[FOMS Endorsement\]\s+Invoice\s+([A-Za-z0-9-]+)/i) || t.match(/Invoice\s+([A-Za-z0-9-]+)/i);
                    const invoiceNumber = invMatch ? invMatch[1] : '';
                    const titleParts = t.split(/\s+-\s+/);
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

            // Upload supporting documents (one or more files) if provided
            if (taskId && newTaskSupportingEvidence.length > 0) {
                const results = await Promise.allSettled(newTaskSupportingEvidence.map(async (file) => {
                    const fileFormData = new FormData();
                    fileFormData.append('file', file);
                    await api.upload(`/api/tasks/${taskId}/attachments`, fileFormData);
                }));
                const failed = results.filter(r => r.status === 'rejected').length;
                const uploaded = results.length - failed;
                setNewTaskSupportingEvidence([]);
                if (failed > 0) {
                    setNewTaskApiError(`${uploaded} attachment(s) uploaded, ${failed} failed.`);
                }
            }
            const assigneeObj = newTaskEligibleEmployees.find(e => e.accountId === newTaskForm.assignedTo);
            setCreatedTaskSuccess({
                taskId,
                title: createdTitle,
                priority: newTaskForm.priority,
                deadline: newTaskForm.deadline,
                assigneeName: assigneeObj?.employeeName || (newTaskForm.assignedTo ? 'Assigned Employee' : 'Team / Department'),
                isDelivery: newEnableDelivery,
                waybillNo: (newDeliveryForm as any).dmsWaybillNo,
                recipientName: newDeliveryForm.recipientName,
                area: newDeliveryForm.area,
            });
            setShowNewTask(false);
            setNewEnableDelivery(false);
            setNewDeliveryForm({
                recipientName: '',
                recipientContact: '',
                deliveryAddress: '',
                area: '',
                senderAddress: '',
                packageDescription: '',
                courierEmployeeId: '',
                courierFullName: '',
                specialInstructions: '',
            });
            fetchManagerTasks();
            refetchPendingOrders();
        } catch (err: any) {
            setNewTaskApiError(err.response?.data?.message || err.response?.data?.Message || err.message || 'Failed to create task.');
        } finally {
            setNewTaskSubmitting(false);
        }
    };

    const handleManagerEditSave = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!tmEditingTask) return;
        const errs: Record<string, string> = {};
        const t = editForm.title.trim();
        if (!t) errs.title = 'Title is required.';
        else if (t.length < 3) errs.title = 'Title must be at least 3 characters.';
        else if (t.length > 150) errs.title = 'Title must not exceed 150 characters.';
        const d = editForm.description.trim();
        if (!d) errs.description = 'Description is required.';
        else if (d.length > 2000) errs.description = 'Description must not exceed 2,000 characters.';
        if (!editForm.priority) errs.priority = 'Priority is required.';

        if (editForm.priority !== 'Urgent' && !tmEditingTask.isSLALocked) {
            if (!editForm.deadline) {
                errs.deadline = 'Deadline is required.';
            } else {
                const selected = new Date(editForm.deadline);
                const now = new Date();
                const todayStart = new Date(now);
                todayStart.setMinutes(todayStart.getMinutes() - 5);
                if (selected < todayStart) {
                    errs.deadline = 'Deadline cannot be in the past.';
                } else if (editForm.priority === 'High') {
                    const maxHigh = new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000 + 300000);
                    if (selected > maxHigh) {
                        errs.deadline = 'For High priority, deadline must be 1 to 2 days only from current date.';
                    }
                } else if (editForm.priority === 'Medium') {
                    const maxMed = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000 + 300000);
                    if (selected > maxMed) {
                        errs.deadline = 'For Medium priority, deadline must be within 1 week (7 days) from current date.';
                    }
                }
            }
        }

        if (Object.keys(errs).length) { setEditErrors(errs); return; }
        setEditErrors({});

        const SCOPE_MAP: Record<string, number> = { SingleEmployee: 0, Team: 1, Department: 2 };
        const scopeNum = SCOPE_MAP[editForm.assignmentScope] ?? 0;

        setEditSubmitting(true);
        setEditApiError('');
        try {
            const editUserIds = scopeNum === 0
                ? (editForm.assignedTo ? [editForm.assignedTo] : [])
                : scopeNum === 1
                    ? editForm.assignedUserIds
                    : [];
            const updatePayload: Record<string, any> = {
                title: t,
                description: d,
                priorityLevel: PRIORITY_NUM_FROM_LABEL[editForm.priority] ?? 1,
                classification: 0,
                assignmentScope: scopeNum,
                isConfidential: editForm.isConfidential,
                assignedUserIds: editUserIds.length > 0 ? editUserIds : undefined,
                assignedDepartmentId: scopeNum === 2 ? editForm.assignedDepartmentId || undefined : undefined,
            };
            if (!tmEditingTask.isSLALocked) {
                updatePayload.deadline = new Date(editForm.deadline).toISOString();
            }
            await api.put(`/api/Task/${tmEditingTask.taskId}`, updatePayload);

            // Upload supporting documents (one or more files) if provided
            if (editTaskSupportingEvidence.length > 0) {
                const results = await Promise.allSettled(editTaskSupportingEvidence.map(async (file) => {
                    const fileFormData = new FormData();
                    fileFormData.append('file', file);
                    await api.upload(`/api/tasks/${tmEditingTask.taskId}/attachments`, fileFormData);
                }));
                const failed = results.filter(r => r.status === 'rejected').length;
                const uploaded = results.length - failed;
                setEditTaskSupportingEvidence([]);
                if (failed > 0) {
                    setEditApiError(`${uploaded} attachment(s) uploaded, ${failed} failed.`);
                }
            }
            success(editForm.isConfidential !== (tmEditingTask.isConfidential ?? false)
                ? 'Confidentiality updated successfully.'
                : 'Task updated successfully.');
            setTmEditingTask(null);
            fetchManagerTasks();
        } catch (err: any) {
            setEditApiError(err.response?.data?.message || err.response?.data?.Message || err.message || 'Failed to update task.');
        } finally {
            setEditSubmitting(false);
        }
    };

    // ── Activity Logs ──
    const [activityLogs, setActivityLogs] = useState<ActivityLog[]>([]);
    const [activityLogPage, setActivityLogPage] = useState(1);
    const [activityLogTotalPages, setActivityLogTotalPages] = useState(1);
    const [activityLogTotalCount, setActivityLogTotalCount] = useState(0);
    const [activityLogLoading, setActivityLogLoading] = useState(false);
    const ACTIVITY_LOG_PAGE_SIZE = 15;
    const [activityLogSearch, setActivityLogSearch] = useState('');

    // ── Notifications ──
    const [headerNotifications, setHeaderNotifications] = useState<import('../../components/GlobalHeader/GlobalHeader').NotificationItem[]>([]);

    const fetchHeaderNotifications = async () => {
        try {
            const res = await api.get('/api/Notification', { pageNumber: 1, pageSize: 10 });
            const json = res.data;
            const d = json?.data;
            if (json?.isSuccess && d?.items) {
                setHeaderNotifications(d.items.map(mapApiNotificationToHeaderItem));
            }
        } catch {
            // keep the current list
        }
    };

    useEffect(() => { fetchHeaderNotifications(); }, []);
    // Live login alerts and Notifications-tab actions refresh the header bell immediately
    useEffect(() => subscribeNotificationsUpdated(() => { fetchHeaderNotifications(); }), []);

    // ── Awaiting Review + Overdue (derived from task status/deadlines) ──
    const [awaitingReviewNotifs, setAwaitingReviewNotifs] = useState<import('../../components/GlobalHeader/GlobalHeader').NotificationItem[]>([]);
    const [overdueNotifs, setOverdueNotifs] = useState<import('../../components/GlobalHeader/GlobalHeader').NotificationItem[]>([]);

    const fetchAwaitingReview = async () => {
        try {
            const extractItems = (res: any) => {
                const json = res?.data;
                return Array.isArray(json)
                    ? json
                    : Array.isArray(json?.data?.items)
                        ? json.data.items
                        : Array.isArray(json?.data)
                            ? json.data
                            : [];
            };
            const [reviewRes, overdueRes] = await Promise.allSettled([
                api.get('/api/Task', { pageNumber: 1, pageSize: 25, status: 2 }),
                api.get('/api/Task', { pageNumber: 1, pageSize: 25, isOverdue: true }),
            ]);
            const seenIds = new Set<string>();
            const raw: any[] = [];
            for (const settled of [reviewRes, overdueRes]) {
                if (settled.status !== 'fulfilled') continue;
                for (const item of extractItems(settled.value)) {
                    const id = String(item.id ?? item.taskId ?? '');
                    if (!id || seenIds.has(id)) continue;
                    seenIds.add(id);
                    raw.push(item);
                }
            }
            const now = new Date();
            const reviewNotifs: import('../../components/GlobalHeader/GlobalHeader').NotificationItem[] = [];
            const overdueNotifsList: import('../../components/GlobalHeader/GlobalHeader').NotificationItem[] = [];
            raw.forEach((t: any) => {
                const taskId = t.id ?? t.taskId;
                const rawTitle = t.title ?? t.taskTitle ?? '';
                const title = rawTitle.length > 50 ? rawTitle.slice(0, 50) + '...' : rawTitle;
                const createdDate = new Date(t.updatedAt ?? t.createdAt ?? new Date().toISOString());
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
                        createdAt: t.updatedAt ?? t.createdAt ?? new Date().toISOString(),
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
                        createdAt: t.updatedAt ?? t.createdAt ?? new Date().toISOString(),
                        read: false,
                        type: 'alert',
                        category: 'system',
                        isToday,
                        source: 'System',
                        relatedEntityId: taskId,
                        relatedEntityType: 'task',
                    });
                }
            });
            setAwaitingReviewNotifs(reviewNotifs);
            setOverdueNotifs(overdueNotifsList);
        } catch { /* silent */ }
    };

    useEffect(() => { fetchAwaitingReview(); }, []);
    useEffect(() => {
        const interval = setInterval(() => {
            fetchHeaderNotifications();
            fetchAwaitingReview();
            if (activeTab === 'tasks') fetchManagerTasks(true);
            // Keep presence (Online/Offline) fresh on the dashboard and the
            // Manage Employees list.
            if (activeTab === 'dashboard' || activeTab === 'employees') {
                fetchEmployees(empPageRef.current, empFiltersRef.current, true);
            }
        }, 30000);
        return () => clearInterval(interval);
    }, [activeTab]);

    const mergedHeaderNotifications = useMemo(() => {
        const realOverdueIds = new Set(
            headerNotifications
                .filter(n => n.relatedEntityId && typeof n.title === 'string' && n.title.toLowerCase().includes('is overdue'))
                .map(n => n.relatedEntityId as string)
        );
        return [...awaitingReviewNotifs, ...overdueNotifs.filter(n => !realOverdueIds.has(n.relatedEntityId as string)), ...headerNotifications];
    }, [awaitingReviewNotifs, overdueNotifs, headerNotifications]);
    // Derived rows (awaiting review/overdue) are computed from live task state and stay in the header
    // dropdown only; the Notifications tab shows the server-filtered feed.

    const handleNewTaskEvaluateSuitability = useCallback(async () => {
        if (newTaskEvaluatingSuitability) return;
        const deptId = newTaskFilterDeptId || newTaskForm.assignedDepartmentId;
        const cacheKey = suitabilityCache.generateKey({
            departmentId: deptId || undefined,
            classification: 0,
        });

        const cached = suitabilityCache.get(cacheKey);
        if (cached && cached.items.length > 0) {
            const top = cached.items[0];
            const ranks: Record<string, { rank?: number; rationale?: string; score: number }> = {};
            cached.items.forEach(item => {
                ranks[item.employeeId] = { rank: item.rank, rationale: item.rationale, score: item.suitabilityScore };
            });
            setNewTaskSuitabilityRanks(ranks);
            setNewTaskRecommendation({
                accountId: top.employeeId,
                employeeName: top.fullName,
                availabilityStatus: 'Available',
                workload: 0,
                reason: top.rationale || `Suitability Score: ${top.suitabilityScore.toFixed(2)} (Cached)`,
                rank: top.rank ?? 1,
            });
            return;
        }

        setNewTaskEvaluatingSuitability(true);
        try {
            const res = await aiService.getSuitabilityPreview(deptId || undefined, 0, 1, deptId ? 10 : 20);
            const items: SuitabilityResponseDTO[] = res.data?.isSuccess && res.data?.data?.items ? res.data.data.items : [];
            if (items.length > 0) {
                const rankedItems = reRankSuitabilityItems(items);
                suitabilityCache.set(cacheKey, rankedItems);
                const ranks: Record<string, { rank?: number; rationale?: string; score: number }> = {};
                rankedItems.forEach(item => {
                    ranks[item.employeeId] = { rank: item.rank, rationale: item.rationale, score: item.suitabilityScore };
                });
                setNewTaskSuitabilityRanks(ranks);
                const top = rankedItems[0];
                setNewTaskRecommendation({
                    accountId: top.employeeId,
                    employeeName: top.fullName,
                    availabilityStatus: 'Available',
                    workload: 0,
                    reason: top.rationale || `Suitability Score: ${top.suitabilityScore.toFixed(2)}`,
                    rank: top.rank ?? 1,
                });
            }
        } catch (err) {
            console.error('Failed to evaluate suitability in Manager New Task modal:', err);
        } finally {
            setNewTaskEvaluatingSuitability(false);
        }
    }, [newTaskEvaluatingSuitability, newTaskFilterDeptId, newTaskForm.assignedDepartmentId]);

    const openManagerTaskById = (id: string) => {
        api.get(`/api/Task/${id}`)
            .then(res => {
                const json = res.data;
                const raw = json?.data ?? json;
                if (raw) {
                    setActiveTab('tasks');
                    setTmDetailTask(mapManagerTaskToView(raw));
                }
            })
            .catch(() => { });
    };
    const [activityLogEmployee, setActivityLogEmployee] = useState('');
    const [activityLogType, setActivityLogType] = useState('');
    const [activityLogDateFrom, setActivityLogDateFrom] = useState('');

    // ── Report tab: employee & department lists for dropdowns (lazy-loaded on first visit) ──
    const [reportTeamMembers, setReportTeamMembers] = useState<{ accountId: string; employeeName: string }[]>([]);
    const [reportFilterDepartments, setReportFilterDepartments] = useState<{ id: string; name: string }[]>([]);
    const [reportFilterEmployees, setReportFilterEmployees] = useState<{ id: string; name: string }[]>([]);
    const reportFilterOptionsLoadedRef = useRef(false);

    useEffect(() => {
        if (activeTab !== 'reports' || reportFilterOptionsLoadedRef.current) return;
        reportFilterOptionsLoadedRef.current = true;
        api.get('/api/reports/filter-options')
            .then(res => {
                const data = res.data;
                if (data?.isSuccess && data?.data) {
                    if (Array.isArray(data.data.departments)) {
                        setReportFilterDepartments(data.data.departments);
                    }
                    if (Array.isArray(data.data.employees)) {
                        setReportFilterEmployees(data.data.employees);
                        setReportTeamMembers(
                            (data.data.employees as { id: string; name: string }[]).map(e => ({
                                accountId: e.id,
                                employeeName: e.name,
                            }))
                        );
                    }
                }
            })
            .catch(() => {
                reportFilterOptionsLoadedRef.current = false;
            });
    }, [activeTab]);
    const [activityLogDateTo, setActivityLogDateTo] = useState('');

    const fetchActivityLogs = async (page: number, silent: boolean = false) => {
        if (!silent) setActivityLogLoading(true);
        try {
            const params: Record<string, any> = { pageNumber: page, pageSize: ACTIVITY_LOG_PAGE_SIZE };
            if (activityLogSearch) params.search = activityLogSearch;
            if (activityLogEmployee) {
                const lookupRes = await api.get(`/api/User/employee-number/${encodeURIComponent(activityLogEmployee)}`).catch(() => null);
                const lookupData = lookupRes?.data;
                const empUserId = lookupData?.data?.id ?? lookupData?.id;
                if (empUserId) params.userId = empUserId;
            }
            if (activityLogType) params.actionType = activityLogType;
            if (activityLogDateFrom) params.dateRangeStart = activityLogDateFrom;
            if (activityLogDateTo) params.dateRangeEnd = activityLogDateTo;
            const res = await api.get('/api/audit-logs', params);
            const json = res.data;
            const d = json?.data;
            if (json?.isSuccess && d?.items) {
                setActivityLogs(d.items.map((log: any) => ({
                    activityLogId: log.id ?? log.activityLogId,
                    userId: log.userId ?? log.accountId ?? '',
                    accountId: log.userId ?? log.accountId ?? '',
                    firstName: log.actorName?.split(' ')[0] ?? log.firstName ?? '',
                    middleName: log.middleName ?? '',
                    lastName: log.actorName?.split(' ').slice(1).join(' ') ?? log.lastName ?? '',
                    activityType: log.actionType ?? log.activityType ?? '',
                    description: log.description ?? '',
                    createdAt: log.timestamp ?? log.createdAt ?? '',
                    actorRole: log.actorRole ?? '',
                    targetEntity: log.targetEntity ?? '',
                    targetEntityId: log.targetEntityId ?? '',
                    ipAddress: log.ipAddress ?? '',
                    oldValue: log.oldValue ?? null,
                    newValue: log.newValue ?? null,
                })));
                setActivityLogPage(d.pageNumber || page);
                setActivityLogTotalPages(d.totalPages || 1);
                setActivityLogTotalCount(d.totalCount ?? d.items.length);
            } else {
                setActivityLogs([]);
                setActivityLogTotalPages(1);
                setActivityLogTotalCount(0);
            }
        } catch {
            setActivityLogs([]);
        } finally {
            if (!silent) setActivityLogLoading(false);
        }
    };

    // Real audit logs only — newest first (server already sorts by timestamp
    // descending; this re-sort guarantees recency ordering regardless of source).
    const allActivityLogs = useMemo(() =>
        [...activityLogs].sort((a, b) =>
            new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
        [activityLogs]);

    // Re-fetch activity logs when the tab becomes active or any filter changes
    useEffect(() => {
        if (activeTab === 'activity_logs' || activeTab === 'dashboard') {
            const hasActiveFilters = Boolean(
                activityLogSearch || activityLogEmployee || activityLogType || activityLogDateFrom || activityLogDateTo
            );
            if (!hasActiveFilters) {
                fetchActivityLogs(1);
                return;
            }
            const timer = setTimeout(() => fetchActivityLogs(1), 400);
            return () => clearTimeout(timer);
        }
    }, [activeTab, activityLogSearch, activityLogEmployee, activityLogType, activityLogDateFrom, activityLogDateTo]);

    // Poll activity logs while the Activity Logs tab is open so new entries
    // appear without reloading the page (silent refresh keeps the filters)
    useEffect(() => {
        if (activeTab !== 'activity_logs' && activeTab !== 'dashboard') return;
        const interval = setInterval(() => {
            fetchActivityLogs(activityLogPage, true);
        }, 30000);
        return () => clearInterval(interval);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeTab, activityLogPage]);

    const fetchBackendRoles = async () => {
        try {
            const res = await api.get('/api/Role');
            const data = res.data;
            const raw = Array.isArray(data) ? data : data.data ?? data.$values ?? [];
            const roleNames = raw.map((r: any) => toDisplayRole(r.displayName ?? r.DisplayName ?? r.name ?? r.Name));
            setRolesList(roleNames);
        } catch (err) {
            console.error('Failed to fetch backend roles:', err);
        }
    };

    const fetchEmployees = (page: number = 1, filters: { search: string; role: string; status: string } = { search: '', role: '', status: '' }, silent: boolean = false) => {
        empPageRef.current = page;
        empFiltersRef.current = filters;
        if (!silent) setEmpLoading(true);
        const params: Record<string, any> = { PageNumber: String(page), PageSize: String(PAGE_SIZE) };
        if (filters.search) params.search = filters.search;
        if (filters.role) params.role = toBackendRole(filters.role);
        if (filters.status) params.status = filters.status === 'Archived' ? 'Deactivated' : filters.status;
        api.get('/api/User', params)
            .then(res => {
                const result = res.data;
                if (!result.isSuccess) throw new Error(result.message ?? 'Failed to fetch');
                const raw: any[] = Array.isArray(result.data?.items) ? result.data.items : (Array.isArray(result.data) ? result.data : []);
                const list: RecentEmployee[] = raw.map((e: any) => ({
                    id: e.id,
                    isEmailVerified: Boolean(e.isEmailVerified),
                    employeeNumber: e.employeeNumber,
                    firstName: e.firstName ?? '',
                    middleName: e.middleName ?? '',
                    lastName: e.lastName ?? '',
                    suffix: e.suffix ?? '',
                    employeeName: e.employeeName ?? buildDisplayName(e.firstName ?? '', e.middleName ?? '', e.lastName ?? '', e.suffix ?? ''),
                    contactNumber: e.contactNumber,
                    role: e.role,
                    accountStatus: e.accountStatus || (e.isDeactivated ? 'Archived' : (e.isActive ? 'Active' : 'Inactive')),
                    presenceStatus: e.presenceStatus ?? 'Offline',
                    email: e.email ?? '',
                    pendingEmail: e.pendingEmail ?? null,
                    pendingEmailRequestedAt: e.pendingEmailRequestedAt ?? null,
                    departmentName: e.departmentName ?? e.DepartmentName ?? '',
                    departmentId: e.departmentId ?? '',
                    jobPositionName: e.jobPositionName ?? '',
                    jobPositionId: e.jobPositionId ?? '',
                    allowedSystems: e.allowedSystems ?? 'STARS',
                    targetSystems: (e.allowedSystems ? e.allowedSystems.split(',') : ['STARS']).map((s: string) => s.trim().toUpperCase()),
                    dmsRole: e.dmsRole,
                    dmsAreas: Array.isArray(e.dmsAreas) ? e.dmsAreas : (e.dmsAreas ? e.dmsAreas.split(',').map((s: string) => s.trim()) : undefined),
                    fomsRole: e.fomsRole,
                    employmentStatus: e.employmentStatus ?? 'Regular',
                    hireDate: e.hireDate ?? null,
                    lockoutEndUtc: e.lockoutEndUtc ?? null,
                    lockoutTier: e.lockoutTier ?? 0,
                    isTemporarilyLocked: Boolean(e.isTemporarilyLocked),
                    attachments: e.attachments ?? [],
                })).filter((e: RecentEmployee) => {
                    if (e.accountStatus === 'Deleted' || e.employeeNumber === currentEmployeeId) return false;
                    if (filters.status) {
                        const filterLower = filters.status.toLowerCase();
                        const statusLower = (e.accountStatus || '').toLowerCase();
                        if (filterLower === 'archived' || filterLower === 'deactivated') {
                            if (statusLower !== 'archived' && statusLower !== 'deactivated') return false;
                        } else if (statusLower !== filterLower) {
                            return false;
                        }
                    }
                    return true;
                });
                setEmployees(list);
                setRecentEmployees(list);
                setEmpTotalPages(result.data?.totalPages ?? 1);
                setEmpPage(page);
            })
            .catch((err: any) => {
                console.error('Error fetching employees:', err);
                setEmployees([]);
                setRecentEmployees([]);
            })
            .finally(() => { if (!silent) setEmpLoading(false); });
    };

    useEffect(() => {
        fetchEmployees(1);

        const hasCachedProfile = Boolean(
            getTabAuthItem('firstName') &&
            getTabAuthItem('lastName') &&
            getTabAuthItem('email')
        );
        if (hasCachedProfile) return;

        // Fetch profile to sync name/contact info to localStorage
        api.get('/api/Auth/me')
            .then(res => {
                const result = res.data;
                if (!result || !result.isSuccess || !result.data) return;
                const p = result.data;
                const firstName = p.firstName ?? '';
                const middleName = p.middleName ?? '';
                const lastName = p.lastName ?? '';
                const suffix = p.suffix ?? '';
                const fullName = buildDisplayName(firstName, middleName, lastName, suffix);

                setTabAuthItem('firstName', firstName);
                setTabAuthItem('middleName', middleName);
                setTabAuthItem('lastName', lastName);
                setTabAuthItem('suffix', suffix);
                setTabAuthItem('contactNumber', p.contactNumber ?? '');
                storeEmailState({ email: p.email ?? '', pendingEmail: p.pendingEmail });
                setTabAuthItem('employeeName', fullName);

                setEmployeeName(fullName);
            })
            .catch((err) => console.error('Profile fetch error:', err));
    }, []);

    useEffect(() => {
        fetchBackendRoles();
    }, []);

    // ── Logout ────────────────────────────────────────────────────────────────
    const handleLogout = () => setLogoutConfirm(true);

    const doLogout = async () => {
        setLogoutLoading(true);
        try {
            await performLogout();
        } finally {
            setLogoutLoading(false);
            setLogoutConfirm(false);
        }
    };

    const handleEmployeeUpdated = (updated: RecentEmployee) => {
        if (updated.accountStatus === '__deleted__') {
            setEmployees(prev => prev.filter(e => e.employeeNumber !== updated.employeeNumber));
            setRecentEmployees(prev => prev.filter(e => e.employeeNumber !== updated.employeeNumber));
        } else {
            setEmployees(prev => prev.map(e => e.employeeNumber === updated.employeeNumber ? updated : e));
            setRecentEmployees(prev => prev.map(e => e.employeeNumber === updated.employeeNumber ? updated : e));
        }
    };

    const handleUnlockEmployee = async (emp: RecentEmployee) => {
        const name = getEmployeeDisplayName(emp) || emp.employeeNumber;
        try {
            await unlockEmployeeAccount(emp);
            // Clear the row immediately, then refresh the page of results in the background.
            handleEmployeeUpdated({ ...emp, lockoutEndUtc: null, lockoutTier: 0, isTemporarilyLocked: false });
            success(`${name}'s account has been unlocked.`);
            fetchEmployees(empPageRef.current, empFiltersRef.current, true);
        } catch (err: any) {
            error(err?.response?.data?.message || err?.response?.data?.Message || err?.message || 'Failed to unlock the account.');
        }
    };

    const pageTitles: Record<NavTab, string> = {
        dashboard: 'Dashboard', employees: 'Manage Employee',
        delivery: 'Delivery Summary', pre_delivery: 'Pre-Delivery Validation', finance: 'FOMS Financial & Client Status', settings: 'Settings',
        roles: 'Role Management', reports: 'Reports', announcements: 'Announcements', notifications: 'Notifications', sessions: 'Sessions', activity_logs: 'Activity Logs', profile: 'My Profile',
        tasks: 'Task Manager',
        team: 'Team Management',
        'org-structure': 'Organizational Structure',
        biomarker: 'Biomarker Alert Dashboard',
        evaluation_templates: 'Evaluation Templates',
        performance_reviews: 'Performance Reviews',
        kpi_configuration: 'KPI Configuration',
    };

    return (
        <div className="dashboard-container">
            <Sidebar
                logoUrl={SpeedexLogo}
                logoText="SPEEDEX"
                navGroups={SIDEBAR_NAV_GROUPS}
                profile={{
                    name: employeeName || 'Manager',
                    role: 'MANAGER',
                    avatarInitials: getInitials(employeeName || 'Manager'),
                }}
                onProfileClick={() => handleNavChange('profile')}
                onLogout={handleLogout}
            />

            <main className="main-viewport">
                <GlobalHeader
                    title={pageTitles[activeTab]}
                    breadcrumbs={
                        activeTab === 'employees' && selectedPanelEmployee
                            ? [{ label: 'Manager' }, { label: pageTitles[activeTab] }, { label: selectedPanelEmployee.employeeName }]
                            : [{ label: 'Manager' }, { label: pageTitles[activeTab] }]
                    }
                    notifications={mergedHeaderNotifications}
                    profile={{
                        name: employeeName || 'Manager',
                        role: 'MANAGER',
                        avatarInitials: getInitials(employeeName || 'Manager'),
                    }}
                    onSettings={() => handleNavChange('settings')}
                    onLogout={handleLogout}
                    onViewAllNotifications={() => handleNavChange('notifications')}
                    onNotificationsUpdate={(items) => {
                        // GlobalHeader pushes back the full merged list (derived
                        // pins + real notifications). Keep only the real rows to
                        // avoid duplicating the pins when the list is re-merged.
                        setHeaderNotifications((items as import('../../components/GlobalHeader/GlobalHeader').NotificationItem[]).filter(n => {
                            const id = String(n.id ?? '');
                            return !id.startsWith('review-') && !id.startsWith('overdue-');
                        }));
                    }}
                    onNotificationAction={n => {
                        if (n.relatedEntityType === 'session') {
                            handleNavChange('sessions');
                            return;
                        }
                        const taskId = n.relatedEntityId
                            || (n as any).relatedTaskId
                            || (n as any).taskId
                            || (typeof n.id === 'string' && (n.id.startsWith('review-') || n.id.startsWith('overdue-'))
                                ? n.id.replace('review-', '').replace('overdue-', '')
                                : null);
                        if (taskId) {
                            openManagerTaskById(taskId);
                        } else if (n.relatedEntityType === 'announcement') {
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
                            employees={employees}
                            recentEmployees={recentEmployees}
                            activityLogs={activityLogs}
                            loading={empLoading}
                            onSelectEmployee={emp => { setEmpModalEditMode(false); setSelectedEmployee(emp); }}
                            onEditEmployee={emp => { setEmpModalEditMode(true); setSelectedEmployee(emp); }}
                            onViewAll={() => { setEmpSubTab('employees'); handleNavChange('employees'); setSelectedPanelEmployee(null); }}
                            onAddEmployee={() => setShowAddModal(true)}
                            onNavigateToFinance={() => handleNavChange('finance')}
                            onNavigateToTeams={() => { setEmpSubTab('teams'); handleNavChange('employees'); }}
                            onViewActivityLogs={() => handleNavChange('activity_logs')}
                            rolesCount={rolesList.length}
                            activityLogPage={activityLogPage}
                            activityLogTotalPages={activityLogTotalPages}
                            onActivityLogPageChange={fetchActivityLogs}
                            onCreateTaskForEndorsement={handleCreateTaskFromEndorsement}
                            onNavigateToCreateTask={handleNavigateToCreateTaskWithIntegration}
                            onOpenTask={(taskId) => {
                                handleManagerTaskView(taskId);
                                handleNavChange('tasks');
                            }}
                        />
                    </>
                )}


                {activeTab === 'employees' && (
                    selectedPanelEmployee ? (
                        <EmployeeDetailPanel
                            employee={selectedPanelEmployee}
                            initialSection={detailPanelInitialSection}
                            tasks={tmTasks}
                            onViewTask={(taskId) => {
                                const found = tmTasks.find(t => t.id === taskId || t.taskId === taskId);
                                if (found) {
                                    setActiveTab('tasks');
                                    setTmDetailTask(mapManagerTaskToView(found));
                                } else {
                                    openManagerTaskById(taskId);
                                }
                            }}
                            onBack={() => setSelectedPanelEmployee(null)}
                            onEmployeeUpdated={updated => {
                                handleEmployeeUpdated(updated);
                                if (updated.accountStatus === '__deleted__') setSelectedPanelEmployee(null);
                                else setSelectedPanelEmployee(updated);
                            }}
                            rolesList={rolesList}
                        />
                    ) : (
                        <ManageEmployeesTab
                            employees={employees} loading={empLoading}
                            onSelectEmployee={emp => { setSelectedPanelEmployee(emp); setDetailPanelInitialSection('overview'); }}
                            onAddEmployee={() => setShowAddModal(true)}
                            empPage={empPage} empTotalPages={empTotalPages} onEmpPageChange={fetchEmployees}
                            onEditEmployee={emp => { setEmpModalEditMode(true); setSelectedEmployee(emp); }}
                            onArchiveEmployee={emp => setarchiveConfirmEmp(emp)}
                            onViewEmployee={emp => { setSelectedPanelEmployee(emp); setDetailPanelInitialSection('overview'); }}
                            onUnlockEmployee={emp => { void handleUnlockEmployee(emp); }}
                            initialSubTab={empSubTab}
                            performanceReviewContent={<PerformanceReviewTab departments={departments} onNavigateToTab={handleNavChange} />}
                            teamContent={<RoleManagementTab singleSection="teams" />}
                            roleContent={<RoleManagementTab hideTeamsTab />}
                            rolesList={rolesList}
                        />
                    )
                )}

                {(activeTab === 'profile' || activeTab === 'settings') && <ProfileTab onProfileUpdate={setEmployeeName} />}

                {activeTab === 'roles' && <RoleManagementTab />}

                {activeTab === 'org-structure' && <OrgStructureTab />}
                {activeTab === 'biomarker' && <BiomarkerDashboard />}

                {activeTab === 'announcements' && (
                    <div className="dashboard-content">
                        <AnnouncementsTab canCreate={true} />
                    </div>
                )}

                {activeTab === 'notifications' && (
                    <div className="dashboard-content">
                        <NotificationsTab
                            onViewSessions={() => handleNavChange('sessions')}
                            onViewTask={(taskId) => {
                                const found = tmTasks.find(t => t.id === taskId);
                                setActiveTab('tasks');
                                if (found) {
                                    setTmDetailTask(mapManagerTaskToView(found));
                                } else {
                                    openManagerTaskById(taskId);
                                }
                            }}
                        />
                    </div>
                )}

                {activeTab === 'sessions' && (
                    <div className="dashboard-content">
                        <SessionsTab />
                    </div>
                )}

                {activeTab === 'tasks' && (
                    <>
                        {tmDetailTask ? (
                            <div className="dashboard-content">
                                <TaskView
                                    task={tmDetailTask}
                                    onEdit={() => { setTmEditingTask(tmDetailTask); setTmDetailTask(null); }}
                                    onReopen={async () => {
                                        error('Reopen is not supported by the backend FSM. Use Cancel to reset the task lifecycle.');
                                    }}
                                    onClose={() => setTmDetailTask(null)}
                                    onApprove={async (id) => {
                                        try {
                                            await api.patch(`/api/Task/${id}/review`, { isApproved: true, remarks: null });
                                            syncDmsTaskCompleted(id).catch(() => { });
                                            window.dispatchEvent(new CustomEvent('stars:dms-task-updated', { detail: { taskId: id } }));
                                            let waybillMsg = '';
                                            try {
                                                const delRes = await api.get(`/api/dms-integration/tasks/${id}/delivery-details`);
                                                const waybill = delRes?.data?.data?.dmsWaybillNo;
                                                if (waybill) {
                                                    waybillMsg = ` DMS Delivery Order created (Waybill: ${waybill}).`;
                                                }
                                            } catch { /* ignore */ }
                                            success(`Task approved.${waybillMsg}`);
                                            setTmDetailTask(null);
                                            fetchManagerTasks();
                                        } catch {
                                            error('Failed to approve task.');
                                        }
                                    }}
                                    onReject={async (id, reason) => {
                                        try {
                                            await api.patch(`/api/Task/${id}/review`, { isApproved: false, remarks: reason });
                                            success('Task returned for rework.');
                                            setTmDetailTask(null);
                                            fetchManagerTasks();
                                        } catch {
                                            error('Failed to reject task.');
                                        }
                                    }}
                                    onDeleteAttachment={handleManagerDeleteAttachment}
                                    onUpdate={(updated) => {
                                        setTmDetailTask(updated);
                                        fetchManagerTasks();
                                    }}
                                    onNavigateToDeliveryTracker={(taskId, waybillNo) => {
                                        setTmDetailTask(null);
                                        setTmTrackerTaskId(taskId);
                                        setTmTrackerWaybill(waybillNo);
                                        handleNavChange('delivery');
                                    }}
                                />
                            </div>
                        ) : (
                            <div className="dashboard-content" style={{ gap: 12 }}>
                                <SubTabNav
                                    className="manage-emp-subtab-nav"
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
                                        teamMembers={managerAssignees}
                                        showSummaryCards={false}
                                        onNewTask={() => { setTaskCreationIntegration(null); setTaskSubTab('create'); }}
                                        onEdit={id => {
                                            const found = tmTasks.find(t => t.id === id);
                                            if (found) {
                                                setTmEditingTask(mapManagerTaskToView(found));
                                            }
                                        }}
                                        onView={handleManagerTaskView}
                                        onArchive={ids => handleManagerTaskArchive(ids)}
                                        onRestore={ids => handleManagerTaskRestore(ids)}
                                        onDelete={ids => handleManagerTaskDelete(ids)}
                                        onMarkDone={ids => handleManagerTaskMarkDone(ids)}
                                        onPushBack={handleManagerTaskPushBack}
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
                                            fetchManagerTasks(true).catch(() => { });
                                        }}
                                    />
                                )}
                                {taskSubTab === 'templates' && (
                                    <TaskTemplatesTab teamMembers={managerAssignees} />
                                )}
                            </div>
                        )}
                    </>
                )}
                {activeTab === 'reports' && (
                    <ReportsErrorBoundary onReset={() => fetchManagerTasks()}>
                        <ReportsTab
                            tasks={tmTasks as any}
                            teamMembers={reportTeamMembers}
                            initialDepartments={reportFilterDepartments}
                            initialEmployees={reportFilterEmployees}
                            canConfigureKpis
                            onNavigateToTab={(tab) => handleNavChange(tab as any)}
                            onViewTask={openManagerTaskById}
                        />
                    </ReportsErrorBoundary>
                )}

                {activeTab === 'delivery' && (
                    <div className="dashboard-content">
                        <DmsDeliveryTab
                            tasks={tmTasks}
                            initialTaskId={tmTrackerTaskId}
                            initialWaybill={tmTrackerWaybill}
                            onClearInitialTarget={() => {
                                setTmTrackerTaskId(undefined);
                                setTmTrackerWaybill(undefined);
                            }}
                            onViewTask={(taskId) => {
                                const found = tmTasks.find(t => t.id === taskId);
                                if (found) {
                                    setActiveTab('tasks');
                                    setTmDetailTask(mapManagerTaskToView(found));
                                }
                                openManagerTaskById(taskId);
                            }}
                        />
                    </div>
                )}
                {activeTab === 'pre_delivery' && (
                    <div className="dashboard-content">
                        <PreDeliveryTab
                            tasks={tmTasks}
                            onCreateTaskForOrder={handleCreateTaskFromPreDeliveryOrder}
                            onViewTask={(taskId) => {
                                const found = tmTasks.find(t => t.id === taskId);
                                if (found) {
                                    setActiveTab('tasks');
                                    setTmDetailTask(mapManagerTaskToView(found));
                                }
                                openManagerTaskById(taskId);
                            }}
                            refreshPendingTrigger={preDeliveryRefreshTrigger}
                            onRefreshPending={refetchPendingOrders}
                            onNavigateToDeliveryTracker={() => handleNavChange('delivery')}
                        />
                    </div>
                )}
                {activeTab === 'finance' && (
                    <div className="dashboard-content">
                        <FomsFinancialMetricsView
                            onCreateTaskForEndorsement={handleCreateTaskFromEndorsement}
                            onNavigateToCreateTask={handleNavigateToCreateTaskWithIntegration}
                            onTaskCreated={() => { fetchManagerTasks(true); }}
                            onViewClientTasks={() => {
                                handleNavChange('tasks');
                            }}
                            onOpenTask={(taskId) => {
                                handleManagerTaskView(taskId);
                                handleNavChange('tasks');
                            }}
                        />
                    </div>
                )}

                {activeTab === 'activity_logs' && (
                    <div className="dashboard-content" style={{ padding: 0 }}>
                        <DataTable
                            title=""
                            headers={['User ID', 'Action', 'Timestamp', 'Activity Description', 'Affected Record', 'IP Address']}
                            searchQuery={activityLogSearch}
                            onSearchChange={val => setActivityLogSearch(val)}
                            searchPlaceholder="Search by user, action, or record…"
                            filterElements={
                                <>
                                    {/* Filter: User */}
                                    <SearchableSelect
                                        value={activityLogEmployee}
                                        onChange={val => setActivityLogEmployee(val)}
                                        placeholder="All Users"
                                        searchPlaceholder="Search users..."
                                        options={recentEmployees.slice(0, 100).map(emp => ({
                                            value: emp.employeeNumber,
                                            label: getEmployeeDisplayName(emp)
                                        }))}
                                        width={180}
                                    />

                                    {/* Filter: Action Type */}
                                    <select
                                        className="mgr-table-filter-select mgr-table-filter-select--lg"
                                        value={activityLogType}
                                        onChange={e => setActivityLogType(e.target.value)}
                                        aria-label="Filter by action type"
                                    >
                                        <option value="">All Action Types</option>
                                        {Object.entries(AUDIT_ACTION_LABELS).map(([value, label]) => (
                                            <option key={value} value={value}>{label}</option>
                                        ))}
                                    </select>

                                    {/* Filter: Single Unified Date Range Calendar Filter */}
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

                                    {/* Clear all filters */}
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
                            loading={activityLogLoading}
                            emptyMessage="No audit logs found."
                            emptyIcon={<Activity size={24} />}
                            totalRecords={activityLogTotalCount}
                            currentPage={activityLogPage}
                            totalPages={activityLogTotalPages}
                            onPageChange={p => fetchActivityLogs(p)}
                        >
                            {/* Rows are already sorted newest-first by allActivityLogs (server + client re-sort) */}
                            {allActivityLogs.map(log => {
                                const isBiomarker = log.activityLogId.startsWith('bio-');
                                const badge = getAuditBadgeStyle(log.activityType, isBiomarker);

                                // ── User cell ─────────────────────────────────────────────
                                // Show only the actor's name and role; database keys stay hidden.
                                const empName = [log.firstName, log.middleName, log.lastName, log.suffix]
                                    .filter(Boolean).join(' ');
                                const displayName = isBiomarker ? 'System (Biomarker)' : (empName || 'System');

                                return (
                                    <tr key={log.activityLogId}>

                                        {/* ── User ID ── */}
                                        <td style={{ fontSize: 13 }}>
                                            <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                                                {displayName}
                                                {log.actorRole && (
                                                    <span style={{ fontWeight: 400, color: 'var(--text-secondary)', marginLeft: 4 }}>
                                                        · {log.actorRole}
                                                    </span>
                                                )}
                                            </div>
                                        </td>

                                        {/* ── Action ── */}
                                        <td>
                                            <span style={{
                                                display: 'inline-flex', alignItems: 'center', gap: 4,
                                                padding: '3px 10px', borderRadius: 999,
                                                fontSize: '0.72rem', fontWeight: 700,
                                                background: badge.background, color: badge.color,
                                            }}>
                                                {formatActionType(log.activityType)}
                                            </span>
                                        </td>

                                        {/* ── Timestamp ── */}
                                        <td style={{ whiteSpace: 'nowrap' }}>
                                            {log.createdAt ? (
                                                <>
                                                    <div style={{ fontSize: 13, color: 'var(--text-primary)', fontWeight: 500 }}>
                                                        {new Date(log.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                                                    </div>
                                                    <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 1 }}>
                                                        {new Date(log.createdAt).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                                                    </div>
                                                </>
                                            ) : '—'}
                                        </td>

                                        {/* ── Activity Description ── */}
                                        <td style={{
                                            padding: '14px 16px',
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
                                                {getActivityDescription(log)}
                                            </div>
                                        </td>

                                        {/* ── Affected Record ── */}
                                        <td style={{ fontSize: 13 }}>
                                            {log.targetEntity ? (
                                                <div style={{ color: 'var(--text-primary)', fontWeight: 500 }}>
                                                    {log.targetEntity}
                                                </div>
                                            ) : (
                                                <span style={{ color: 'var(--text-muted)' }}>—</span>
                                            )}
                                        </td>

                                        {/* ── IP Address ── */}
                                        <td style={{ fontSize: 12, fontFamily: 'monospace', color: log.ipAddress ? 'var(--text-primary)' : 'var(--text-muted)' }}>
                                            {log.ipAddress || '—'}
                                        </td>

                                    </tr>
                                );
                            })}
                        </DataTable>
                    </div>
                )}
                {activeTab === 'evaluation_templates' && (
                    <div className="dashboard-content" style={{ padding: '16px 20px' }}>
                        <div style={{ width: '100%', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
                            <EvaluationTemplateTab departments={departments} />
                        </div>
                    </div>
                )}

                {activeTab === 'kpi_configuration' && (
                    <div className="dashboard-content" style={{ padding: '16px 20px' }}>
                        <div style={{ width: '100%', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
                            <KpiConfigurationTab departments={departments} />
                        </div>
                    </div>
                )}

                {activeTab === 'performance_reviews' && (
                    <div className="dashboard-content" style={{ padding: '24px 32px' }}>
                        <div style={{ width: '100%', margin: '0 auto' }}>
                            <PerformanceReviewTab departments={departments} onNavigateToTab={handleNavChange} />
                        </div>
                    </div>
                )}
            </main>

            {showAddModal && (
                <AddEmployeeModal onClose={() => setShowAddModal(false)} onSuccess={newEmp => {
                    setEmployees(prev => [newEmp, ...prev]);
                    setRecentEmployees(prev => [newEmp, ...prev]);
                    fetchActivityLogs(1);
                }} />
            )}

            {selectedEmployee && (
                <EmployeeDetailModal
                    employee={selectedEmployee}
                    onClose={() => setSelectedEmployee(null)}
                    onUpdated={handleEmployeeUpdated}
                    initialEditMode={empModalEditMode}
                    rolesList={rolesList}
                />
            )}

            {/* ── Archive employee Confirmation Modal ── */}
            <ConfirmationModal
                isOpen={!!archiveConfirmEmp}
                variant="warning"
                title="Archive employee account?"
                description={
                    archiveConfirmEmp ? (
                        <>
                            Are you sure you want to archive <strong>{getEmployeeDisplayName(archiveConfirmEmp)}</strong>? The account will be moved to an archived read-only state.
                        </>
                    ) : null
                }
                notice="Historical leave records, tasks, and activity logs for this employee will be preserved in a read-only state."
                confirmLabel="Archive employee"
                cancelLabel="Cancel"
                isLoading={archiveSubmitting}
                onConfirm={async () => {
                    if (!archiveConfirmEmp) return;
                    setarchiveSubmitting(true);
                    try {
                        const lookupRes = await api.get(`/api/User/employee-number/${encodeURIComponent(archiveConfirmEmp.employeeNumber)}`);
                        const lookupData = lookupRes.data;
                        const userId = lookupData?.data?.id ?? lookupData?.id;
                        if (!userId) throw new Error('Employee not found.');
                        await api.patch(`/api/User/${userId}/deactivate`);
                        success(`${getEmployeeDisplayName(archiveConfirmEmp)} has been archived.`);
                        const updatedEmp = { ...archiveConfirmEmp, accountStatus: 'Archived', isActive: false, isDeactivated: true };
                        setEmployees(prev => prev.map(e => e.employeeNumber === archiveConfirmEmp.employeeNumber ? updatedEmp : e));
                        setRecentEmployees(prev => prev.map(e => e.employeeNumber === archiveConfirmEmp.employeeNumber ? updatedEmp : e));
                    } catch (err: any) {
                        error(err.response?.data?.message || err.response?.data?.Message || err.message || 'Failed to Archive employee.');
                    } finally {
                        setarchiveSubmitting(false);
                        setarchiveConfirmEmp(null);
                    }
                }}
                onCancel={() => setarchiveConfirmEmp(null)}
            />

            {/* ── Logout Confirmation Modal ── */}
            <ConfirmationModal
                isOpen={logoutConfirm}
                variant="neutral"
                title="Log out of STARS?"
                description="You will be signed out of your current session. Any unsaved changes will be lost."
                confirmLabel="Log out"
                cancelLabel="Stay"
                isLoading={logoutLoading}
                onConfirm={doLogout}
                onCancel={() => setLogoutConfirm(false)}
            />



            {/* ── New Task Modal ── */}
            {showNewTask && (() => {
                const attachmentAndVisibility = (
                    <>
                        {/* ── Supporting Document ── */}
                        <div className="fm-section fm-section-card">
                            <h5 className="fm-section-title">Attachment</h5>
                            <div className="fm-field">
                                <label className="fm-label">Supporting Document <span style={{ fontSize: 11, color: '#94a3b8', fontWeight: 400 }}>(optional) — select one or more files</span></label>
                                {newTaskForm.supportingEvidenceUrl && newTaskSupportingEvidence.length === 0 && (
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4, padding: '8px 12px', background: 'rgba(0,169,157,0.04)', border: '1px solid rgba(0,169,157,0.15)', borderRadius: 8, marginBottom: 8 }}>
                                        <span style={{ fontSize: 12, color: 'var(--primary)', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                            {(newTaskForm.supportingEvidenceUrl.split('/').pop() || '').replace(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}_/i, '')}
                                        </span>
                                    </div>
                                )}
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4 }}>
                                    <input ref={newTaskFileRef} type="file" multiple accept=".pdf,.docx,.xlsx,.jpg,.jpeg,.png"
                                        onChange={e => {
                                            const files = Array.from(e.target.files ?? []);
                                            if (newTaskFileRef.current) newTaskFileRef.current.value = '';
                                            if (files.length === 0) return;
                                            const allowed = ['pdf', 'docx', 'xlsx', 'jpg', 'jpeg', 'png'];
                                            for (const file of files) {
                                                const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
                                                if (!allowed.includes(ext)) { setNewTaskApiError('Invalid file format. Allowed: PDF, DOCX, XLSX, JPG, PNG.'); return; }
                                                if (file.size > 20 * 1024 * 1024) { setNewTaskApiError('File size must not exceed 20MB.'); return; }
                                            }
                                            setNewTaskApiError('');
                                            const existingKeys = new Set(newTaskSupportingEvidence.map(f => `${f.name}-${f.size}`));
                                            const newUnique = files.filter(f => !existingKeys.has(`${f.name}-${f.size}`));
                                            setNewTaskSupportingEvidence(prev => [...prev, ...newUnique]);
                                        }}
                                        style={{ display: newTaskSupportingEvidence.length > 0 ? 'none' : 'block', flex: 1, fontSize: 13 }} />
                                </div>
                                {newTaskSupportingEvidence.length > 0 && (
                                    <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 6 }}>
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                            {newTaskSupportingEvidence.map((file, idx) => (
                                                <div key={`${file.name}-${idx}`} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', background: 'rgba(0,169,157,0.05)', border: '1px solid rgba(0,169,157,0.18)', borderRadius: 6 }}>
                                                    <span style={{ fontSize: 11, color: 'var(--status-active)', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                                        ✓ {file.name} ({(file.size / 1024 / 1024).toFixed(1)} MB)
                                                    </span>
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            const next = newTaskSupportingEvidence.filter((_, i) => i !== idx);
                                                            setNewTaskSupportingEvidence(next);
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
                                                onClick={() => newTaskFileRef.current?.click()}
                                                style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '5px 12px', fontSize: 12, fontWeight: 600, color: 'var(--primary, #0284c7)', background: 'rgba(2, 132, 199, 0.08)', border: '1px dashed rgba(2, 132, 199, 0.4)', borderRadius: 6, cursor: 'pointer' }}
                                            >
                                                <Plus size={13} /> Upload more
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setNewTaskSupportingEvidence([]);
                                                    if (newTaskFileRef.current) newTaskFileRef.current.value = '';
                                                }}
                                                style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#ee5d50', padding: 4, fontSize: 11, fontWeight: 600 }}
                                            >
                                                Clear all
                                            </button>
                                        </div>
                                        <span style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>
                                            {newTaskSupportingEvidence.length} file{newTaskSupportingEvidence.length === 1 ? '' : 's'} selected — uploaded after the task is saved.
                                        </span>
                                    </div>
                                )}
                            </div>
                        </div>

                        <div className="fm-section fm-section-card">
                            <h5 className="fm-section-title">Visibility</h5>
                            <label className={`conf-card${newTaskForm.isConfidential ? ' active' : ''}`}>
                                <input type="checkbox" checked={newTaskForm.isConfidential}
                                    onChange={e => setNewTaskForm(p => ({ ...p, isConfidential: e.target.checked }))} />
                                <div className="conf-card-body">
                                    <div className="conf-label-row">
                                        <span className="conf-icon">
                                            <Lock size={14} color={newTaskForm.isConfidential ? '#ee5d50' : 'var(--text-secondary)'} />
                                        </span>
                                        <span className="conf-title">Confidential Task</span>
                                        {newTaskForm.isConfidential && <span className="conf-badge">Restricted</span>}
                                    </div>
                                    <span className="conf-desc">
                                        {newTaskForm.isConfidential ? (
                                            <>Only <strong>Coordinators</strong> &amp; <strong>Manager</strong> can view this task</>
                                        ) : (
                                            'Restrict visibility to Coordinators and Manager only'
                                        )}
                                    </span>
                                </div>
                            </label>
                        </div>
                    </>
                );
                return (
                    <FormModal
                        isOpen={true}
                        onClose={() => setShowNewTask(false)}
                        title={newEnableDelivery ? "Create Pre-Delivery Operational Task" : "Create New Task"}
                        subtitle={newEnableDelivery ? "Configure operational parameters and assign this pre-delivery order to create a STARS task before dispatch." : "Fill in the details to create a new task."}
                        apiError={newTaskApiError}
                        onSubmit={handleManagerCreateTask}
                        isSubmitting={newTaskSubmitting}
                        size="xl"
                        submitLabel={newEnableDelivery ? "Create & Initialize Task" : "Create Task"}
                    >
                        <div className="mgr-modal-hierarchy fm-two-col">
                            <div className="fm-col">
                                <div className="fm-section fm-section-card">
                                    <h5 className="fm-section-title">Task Information</h5>
                                    <div className="fm-field">
                                        <div className="ai-suggest-label-row">
                                            <label className="fm-label" style={{ marginBottom: 0 }}>Task Title <span style={{ color: 'var(--status-failed, #ee5d50)' }}>*</span></label>
                                            <AiTextSuggestButton mode="title" state={aiNewTaskTitleSuggest} />
                                        </div>
                                        <input
                                            className="fm-input"
                                            value={newTaskForm.title}
                                            onChange={e => setNewTaskForm(p => ({ ...p, title: e.target.value }))}
                                            maxLength={150}
                                            placeholder="Enter task title"
                                        />
                                        <AiTextSuggestPreview
                                            mode="title"
                                            state={aiNewTaskTitleSuggest}
                                            onApply={val => {
                                                setNewTaskForm(p => ({ ...p, title: val }));
                                                setNewTaskErrors(p => ({ ...p, title: '' }));
                                            }}
                                        />
                                        {newTaskErrors.title && (
                                            <span style={{ fontSize: 11, color: 'var(--status-failed, #ee5d50)', display: 'flex', alignItems: 'center', gap: 4, marginTop: 4 }}>
                                                <AlertCircle size={11} />{newTaskErrors.title}
                                            </span>
                                        )}
                                        {!newTaskErrors.title && newTaskForm.title.trim().length >= 3 && (() => {
                                            const preview = resolveIncrementalTitlePreview(newTaskForm.title, (tmTasks || []).map(taskItem => taskItem.name || ''));
                                            if (preview && preview !== newTaskForm.title.trim()) {
                                                return (
                                                    <span style={{ fontSize: 11, color: '#0284c7', display: 'flex', alignItems: 'center', gap: 4, marginTop: 4 }}>
                                                        <Info size={11} /> Existing title found: will create as &quot;<strong>{preview}</strong>&quot;
                                                    </span>
                                                );
                                            }
                                            return null;
                                        })()}
                                    </div>
                                    <div className="fm-field">
                                        <div className="ai-suggest-label-row">
                                            <label className="fm-label" style={{ marginBottom: 0 }}>Description <span style={{ color: 'var(--status-failed, #ee5d50)' }}>*</span></label>
                                            <AiTextSuggestButton mode="description" state={aiNewTaskDescSuggest} />
                                        </div>
                                        <textarea
                                            className="fm-input"
                                            rows={4}
                                            value={newTaskForm.description}
                                            onChange={e => setNewTaskForm(p => ({ ...p, description: e.target.value }))}
                                            maxLength={2000}
                                            placeholder="Describe the task…"
                                        />
                                        <AiTextSuggestPreview
                                            mode="description"
                                            state={aiNewTaskDescSuggest}
                                            onApply={val => {
                                                setNewTaskForm(p => ({ ...p, description: val }));
                                                setNewTaskErrors(p => ({ ...p, description: '' }));
                                            }}
                                        />
                                        {newTaskErrors.description && (
                                            <span style={{ fontSize: 11, color: 'var(--status-failed, #ee5d50)', display: 'flex', alignItems: 'center', gap: 4, marginTop: 4 }}>
                                                <AlertCircle size={11} />{newTaskErrors.description}
                                            </span>
                                        )}
                                    </div>
                                </div>

                                <div className="fm-section fm-section-card">
                                    <h5 className="fm-section-title">Schedule &amp; Priority</h5>
                                    <div className="fm-field-grid">
                                        <div className="fm-field">
                                            <label className="fm-label">Task Title <span style={{ color: 'var(--status-failed, #ee5d50)' }}>*</span></label>
                                            <input
                                                className="fm-input"
                                                value={newTaskForm.title}
                                                onChange={e => setNewTaskForm(p => ({ ...p, title: e.target.value }))}
                                                maxLength={150}
                                                placeholder="Enter task title"
                                            />
                                            {newTaskErrors.title && (
                                                <span style={{ fontSize: 11, color: 'var(--status-failed, #ee5d50)', display: 'flex', alignItems: 'center', gap: 4, marginTop: 4 }}>
                                                    <AlertCircle size={11} />{newTaskErrors.title}
                                                </span>
                                            )}
                                            {!newTaskErrors.title && newTaskForm.title.trim().length >= 3 && (() => {
                                                const preview = resolveIncrementalTitlePreview(newTaskForm.title, (tmTasks || []).map(taskItem => taskItem.name || ''));
                                                if (preview && preview !== newTaskForm.title.trim()) {
                                                    return (
                                                        <span style={{ fontSize: 11, color: '#0284c7', display: 'flex', alignItems: 'center', gap: 4, marginTop: 4 }}>
                                                            <Info size={11} /> Existing title found: will create as &quot;<strong>{preview}</strong>&quot;
                                                        </span>
                                                    );
                                                }
                                                return null;
                                            })()}
                                        </div>
                                        <div className="fm-field">
                                            <label className="fm-label">Description <span style={{ color: 'var(--status-failed, #ee5d50)' }}>*</span></label>
                                            <textarea
                                                className="fm-input"
                                                rows={4}
                                                value={newTaskForm.description}
                                                onChange={e => setNewTaskForm(p => ({ ...p, description: e.target.value }))}
                                                maxLength={2000}
                                                placeholder="Describe the task…"
                                            />
                                            {newTaskErrors.description && (
                                                <span style={{ fontSize: 11, color: 'var(--status-failed, #ee5d50)', display: 'flex', alignItems: 'center', gap: 4, marginTop: 4 }}>
                                                    <AlertCircle size={11} />{newTaskErrors.description}
                                                </span>
                                            )}
                                        </div>
                                    </div>

                                    <div className="fm-section fm-section-card">
                                        <h5 className="fm-section-title">Schedule &amp; Priority</h5>
                                        <div className="fm-field-grid">
                                            <div className="fm-field">
                                                <label className="fm-label">Priority <span style={{ color: 'var(--status-failed, #ee5d50)' }}>*</span></label>
                                                <select
                                                    className="fm-select"
                                                    value={newTaskForm.priority}
                                                    onChange={e => {
                                                        const val = e.target.value;
                                                        const range = getPriorityDeadlineRange(val);
                                                        let newDl = newTaskForm.deadline;
                                                        if (val === 'Urgent') {
                                                            newDl = range.min;
                                                        } else if (range.max && newTaskForm.deadline && new Date(newTaskForm.deadline) > new Date(range.max)) {
                                                            newDl = range.max;
                                                        } else if (!newTaskForm.deadline && val) {
                                                            newDl = range.max || new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 16);
                                                        }
                                                        setNewTaskForm(p => ({ ...p, priority: val, deadline: newDl }));
                                                    }}
                                                >
                                                    <option value="">Select priority</option>
                                                    <option value="Low">🟢 Low</option>
                                                    <option value="Medium">🟡 Medium</option>
                                                    <option value="High">🟠 High</option>
                                                    <option value="Urgent">🔴 Urgent</option>
                                                </select>
                                                {newTaskErrors.priority && (
                                                    <span style={{ fontSize: 11, color: 'var(--status-failed, #ee5d50)', display: 'flex', alignItems: 'center', gap: 4, marginTop: 4 }}>
                                                        <AlertCircle size={11} />{newTaskErrors.priority}
                                                    </span>
                                                )}
                                                {!newTaskErrors.priority && newTaskForm.priority === 'Urgent' && (
                                                    <span style={{ fontSize: 11, color: '#7c1d1d', marginTop: 3, display: 'flex', alignItems: 'center', gap: 4 }}>
                                                        <Lock size={11} /> Urgent — deadline auto-set to 24h from creation (SLA enforced)
                                                    </span>
                                                )}
                                            </div>
                                            <div className="fm-field">
                                                {(() => {
                                                    const range = getPriorityDeadlineRange(newTaskForm.priority);
                                                    const quickPicks = getQuickPickOptions(newTaskForm.priority);
                                                    return (
                                                        <>
                                                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                                                                <label className="fm-label" style={{ marginBottom: 0 }}>
                                                                    Deadline <span style={{ color: 'var(--status-failed, #ee5d50)' }}>*</span>
                                                                    {newTaskForm.priority === 'Urgent' && (
                                                                        <span style={{ marginLeft: 6, fontSize: 10, fontWeight: 700, color: '#7c1d1d', background: '#fef2f2', padding: '1px 6px', borderRadius: 4, display: 'inline-flex', alignItems: 'center', gap: 3, verticalAlign: 'middle' }}>
                                                                            <Lock size={10} /> SLA LOCKED
                                                                        </span>
                                                                    )}
                                                                    {newEnableDelivery && (
                                                                        <span style={{ marginLeft: 6, fontSize: 10, fontWeight: 700, color: '#0369a1', background: '#e0f2fe', padding: '1px 6px', borderRadius: 4, display: 'inline-flex', alignItems: 'center', gap: 3, verticalAlign: 'middle' }}>
                                                                            <Lock size={10} /> DMS PRE-SET DEADLINE
                                                                        </span>
                                                                    )}
                                                                </label>
                                                                {!newEnableDelivery && range.maxLabel && (
                                                                    <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--primary, #0284c7)', background: 'rgba(2,132,199,0.08)', padding: '1px 6px', borderRadius: 4 }}>
                                                                        Max: {range.maxLabel}
                                                                    </span>
                                                                )}
                                                            </div>
                                                            <input
                                                                type="datetime-local"
                                                                className="fm-input"
                                                                value={newTaskForm.deadline}
                                                                onChange={e => setNewTaskForm(p => ({ ...p, deadline: e.target.value }))}
                                                                disabled={newTaskForm.priority === 'Urgent' || newEnableDelivery}
                                                                min={newEnableDelivery ? undefined : range.min}
                                                                max={newEnableDelivery ? undefined : range.max}
                                                                style={(newTaskForm.priority === 'Urgent' || newEnableDelivery) ? { background: '#f1f5f9', cursor: 'not-allowed', opacity: 0.8, marginTop: 4 } : { marginTop: 4 }}
                                                            />
                                                            {newEnableDelivery && newTaskForm.deadline && (
                                                                <div>
                                                                    <span style={{ fontSize: 11, color: '#0369a1', marginTop: 3, display: 'block' }}>
                                                                        Deadline is synchronized and pre-set from DMS.
                                                                    </span>
                                                                    <div className="dms-deadline-dateonly-display" data-testid="dms-dateonly-display" style={{ marginTop: 4, display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: '#0369a1' }}>
                                                                        <Calendar size={13} />
                                                                        <span>DMS Delivery Deadline: {formatDateOnly(newTaskForm.deadline)}</span>
                                                                    </div>
                                                                </div>
                                                            )}
                                                            {quickPicks.length > 0 && newTaskForm.priority !== 'Urgent' && !newEnableDelivery && (
                                                                <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 4, flexWrap: 'wrap' }}>
                                                                    <span style={{ fontSize: 10, color: 'var(--text-secondary, #64748b)', fontWeight: 600 }}>Quick Pick:</span>
                                                                    {quickPicks.map(qp => (
                                                                        <button
                                                                            key={qp.label}
                                                                            type="button"
                                                                            onClick={() => setNewTaskForm(p => ({ ...p, deadline: qp.value }))}
                                                                            style={{
                                                                                fontSize: 10,
                                                                                fontWeight: 600,
                                                                                padding: '2px 6px',
                                                                                borderRadius: 4,
                                                                                border: '1px solid var(--border, #e2e8f0)',
                                                                                background: newTaskForm.deadline === qp.value ? 'var(--primary, #0284c7)' : 'var(--bg-surface, #fff)',
                                                                                color: newTaskForm.deadline === qp.value ? '#fff' : 'var(--text-secondary, #64748b)',
                                                                                cursor: 'pointer'
                                                                            }}
                                                                        >
                                                                            {qp.label}
                                                                        </button>
                                                                    ))}
                                                                </div>
                                                            )}
                                                            {newTaskErrors.deadline && (
                                                                <span style={{ fontSize: 11, color: 'var(--status-failed, #ee5d50)', display: 'flex', alignItems: 'center', gap: 4, marginTop: 4 }}>
                                                                    <AlertCircle size={11} />{newTaskErrors.deadline}
                                                                </span>
                                                            )}
                                                        </>
                                                    );
                                                })()}
                                            </div>
                                        </div>
                                    </div>

                                    {!newEnableDelivery && attachmentAndVisibility}
                                    {newEnableDelivery && (
                                        <div className="fm-section" style={{ border: '1.5px solid var(--primary, #0284c7)', borderRadius: 8, padding: 12, background: 'rgba(2, 132, 199, 0.03)' }}>
                                            <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontWeight: 600, fontSize: 13, color: 'var(--text-primary)', margin: 0 }}>
                                                <input
                                                    type="checkbox"
                                                    checked={newEnableDelivery}
                                                    onChange={e => {
                                                        const checked = e.target.checked;
                                                        setNewEnableDelivery(checked);
                                                        if (checked && !newDeliveryForm.packageDescription) {
                                                            setNewDeliveryForm(prev => ({ ...prev, packageDescription: newTaskForm.title }));
                                                        }
                                                    }}
                                                />
                                                <Truck size={15} color="var(--primary, #0284c7)" />
                                                <span>Require Delivery via DMS (Auto-Generate Waybill)</span>
                                            </label>
                                            <p style={{ margin: '3px 0 0 24px', fontSize: 11, color: 'var(--text-secondary)' }}>
                                                Attach recipient drop-off address and parcel details for automatic DMS dispatch upon completion.
                                            </p>

                                            <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
                                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                                                    <div className="fm-field" style={{ margin: 0 }}>
                                                        <label className="fm-label" style={{ fontSize: 11 }}>Recipient Full Name <span style={{ color: 'var(--status-failed, #ee5d50)' }}>*</span></label>
                                                        <input
                                                            className="fm-input"
                                                            value={newDeliveryForm.recipientName}
                                                            onChange={e => setNewDeliveryForm(prev => ({ ...prev, recipientName: e.target.value }))}
                                                            placeholder="e.g. Engr. Roberto Cruz"
                                                            style={{ fontSize: 12 }}
                                                        />
                                                        {newTaskErrors.recipientName && (
                                                            <span style={{ fontSize: 10, color: '#ee5d50', marginTop: 2, display: 'block' }}>{newTaskErrors.recipientName}</span>
                                                        )}
                                                    </div>
                                                    <div className="fm-field" style={{ margin: 0 }}>
                                                        <label className="fm-label" style={{ fontSize: 11 }}>Recipient Contact Number <span style={{ color: 'var(--status-failed, #ee5d50)' }}>*</span></label>
                                                        <input
                                                            className="fm-input"
                                                            value={newDeliveryForm.recipientContact}
                                                            onChange={e => setNewDeliveryForm(prev => ({ ...prev, recipientContact: e.target.value }))}
                                                            placeholder="e.g. 09171234567"
                                                            style={{ fontSize: 12 }}
                                                        />
                                                        {newTaskErrors.recipientContact && (
                                                            <span style={{ fontSize: 10, color: '#ee5d50', marginTop: 2, display: 'block' }}>{newTaskErrors.recipientContact}</span>
                                                        )}
                                                    </div>
                                                </div>
                                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                                                    <div className="fm-field" style={{ margin: 0 }}>
                                                        <label className="fm-label" style={{ fontSize: 11 }}>Area / City</label>
                                                        <input
                                                            className="fm-input"
                                                            value={newDeliveryForm.area}
                                                            onChange={e => setNewDeliveryForm(prev => ({ ...prev, area: e.target.value }))}
                                                            placeholder="e.g. Taguig, Makati"
                                                            style={{ fontSize: 12 }}
                                                        />
                                                    </div>
                                                    <div className="fm-field" style={{ margin: 0 }}>
                                                        <label className="fm-label" style={{ fontSize: 11 }}>Sender / Pickup Address</label>
                                                        <input
                                                            className="fm-input"
                                                            value={newDeliveryForm.senderAddress}
                                                            onChange={e => setNewDeliveryForm(prev => ({ ...prev, senderAddress: e.target.value }))}
                                                            placeholder="e.g. STARS Operations Office"
                                                            style={{ fontSize: 12 }}
                                                        />
                                                    </div>
                                                </div>
                                                <div className="fm-field" style={{ margin: 0 }}>
                                                    <label className="fm-label" style={{ fontSize: 11 }}>Delivery Destination Address <span style={{ color: 'var(--status-failed, #ee5d50)' }}>*</span></label>
                                                    <textarea
                                                        className="fm-input"
                                                        rows={2}
                                                        value={newDeliveryForm.deliveryAddress}
                                                        onChange={e => setNewDeliveryForm(prev => ({ ...prev, deliveryAddress: e.target.value }))}
                                                        placeholder="e.g. Tower 2, High Street South, Bonifacio Global City, Taguig"
                                                        style={{ fontSize: 12 }}
                                                    />
                                                    {newTaskErrors.deliveryAddress && (
                                                        <span style={{ fontSize: 10, color: '#ee5d50', marginTop: 2, display: 'block' }}>{newTaskErrors.deliveryAddress}</span>
                                                    )}
                                                </div>
                                                <div className="fm-field" style={{ margin: 0 }}>
                                                    <label className="fm-label" style={{ fontSize: 11 }}>Package Description</label>
                                                    <input
                                                        className="fm-input"
                                                        value={newDeliveryForm.packageDescription}
                                                        onChange={e => setNewDeliveryForm(prev => ({ ...prev, packageDescription: e.target.value }))}
                                                        placeholder="e.g. Confidential Project Dossier"
                                                        style={{ fontSize: 12 }}
                                                    />
                                                </div>
                                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                                                    <div className="fm-field" style={{ margin: 0 }}>
                                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                                            <label className="fm-label" style={{ fontSize: 11 }}>Courier Employee ID (Optional)</label>
                                                            {newDeliveryForm.courierEmployeeId && (() => {
                                                                const courierId = newDeliveryForm.courierEmployeeId.trim().toLowerCase();
                                                                const emp = employees.find(e =>
                                                                    (e.employeeNumber && e.employeeNumber.toLowerCase() === courierId) ||
                                                                    (e.id && e.id.toLowerCase() === courierId)
                                                                );
                                                                const driverName = (newDeliveryForm as any).courierFullName || emp?.employeeName;
                                                                const driverDisplay = formatDriverDisplay(driverName, newDeliveryForm.courierEmployeeId, undefined, { layout: 'id-first' });
                                                                return (
                                                                    <span style={{ fontSize: 10, color: '#0369a1', fontWeight: 600 }} data-testid="dms-paired-driver-label">
                                                                        {driverDisplay.displayText}
                                                                    </span>
                                                                );
                                                            })()}
                                                        </div>
                                                        <input
                                                            className="fm-input"
                                                            value={newDeliveryForm.courierEmployeeId}
                                                            onChange={e => {
                                                                const val = e.target.value;
                                                                const matched = employees.find(emp =>
                                                                    (emp.employeeNumber && emp.employeeNumber.toLowerCase() === val.trim().toLowerCase()) ||
                                                                    (emp.id && emp.id.toLowerCase() === val.trim().toLowerCase())
                                                                );
                                                                setNewDeliveryForm(prev => {
                                                                    const next = { ...prev, courierEmployeeId: val };
                                                                    if (matched && !prev.courierFullName) {
                                                                        next.courierFullName = matched.employeeName;
                                                                    }
                                                                    return next;
                                                                });
                                                                if (matched) {
                                                                    setNewTaskForm(prev => ({ ...prev, assignedTo: matched.id }));
                                                                    setNewTaskErrors(prev => ({ ...prev, assignedTo: '' }));
                                                                }
                                                            }}
                                                            placeholder="e.g. DRV-001"
                                                            style={{ fontSize: 12 }}
                                                            data-testid="pre-delivery-courier-id-input"
                                                        />
                                                    </div>
                                                    <div className="fm-field" style={{ margin: 0 }}>
                                                        <label className="fm-label" style={{ fontSize: 11 }}>Courier Name (Optional)</label>
                                                        <input
                                                            className="fm-input"
                                                            value={(newDeliveryForm as any).courierFullName || ''}
                                                            onChange={e => setNewDeliveryForm(prev => ({ ...prev, courierFullName: e.target.value }))}
                                                            placeholder="e.g. Ricardo Bautista"
                                                            style={{ fontSize: 12 }}
                                                            data-testid="pre-delivery-courier-name-input"
                                                        />
                                                    </div>
                                                </div>
                                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
                                                    <div className="fm-field" style={{ margin: 0 }}>
                                                        <label className="fm-label" style={{ fontSize: 11 }}>Item Count</label>
                                                        <input
                                                            type="number"
                                                            min="1"
                                                            className="fm-input"
                                                            value={(newDeliveryForm as any).itemCount ?? ''}
                                                            onChange={e => setNewDeliveryForm(prev => ({ ...prev, itemCount: e.target.value ? parseInt(e.target.value, 10) : undefined } as any))}
                                                            placeholder="e.g. 3"
                                                            style={{ fontSize: 12 }}
                                                            data-testid="delivery-form-item-count"
                                                        />
                                                    </div>
                                                    <div className="fm-field" style={{ margin: 0 }}>
                                                        <label className="fm-label" style={{ fontSize: 11 }}>Weight</label>
                                                        <input
                                                            className="fm-input"
                                                            value={(newDeliveryForm as any).weight || ''}
                                                            onChange={e => setNewDeliveryForm(prev => ({ ...prev, weight: e.target.value } as any))}
                                                            placeholder="e.g. 2.5 kg"
                                                            style={{ fontSize: 12 }}
                                                            data-testid="delivery-form-weight"
                                                        />
                                                    </div>
                                                    <div className="fm-field" style={{ margin: 0 }}>
                                                        <label className="fm-label" style={{ fontSize: 11 }}>Package Type</label>
                                                        <input
                                                            className="fm-input"
                                                            value={(newDeliveryForm as any).packageType || ''}
                                                            onChange={e => setNewDeliveryForm(prev => ({ ...prev, packageType: e.target.value } as any))}
                                                            placeholder="e.g. Box, Parcel"
                                                            style={{ fontSize: 12 }}
                                                            data-testid="delivery-form-package-type"
                                                        />
                                                    </div>
                                                    <div className="fm-field" style={{ margin: 0 }}>
                                                        <label className="fm-label" style={{ fontSize: 11 }}>Task Type</label>
                                                        <input
                                                            className="fm-input"
                                                            value={(newDeliveryForm as any).taskType || ''}
                                                            onChange={e => setNewDeliveryForm(prev => ({ ...prev, taskType: e.target.value } as any))}
                                                            placeholder="e.g. Standard Delivery"
                                                            style={{ fontSize: 12 }}
                                                            data-testid="delivery-form-task-type"
                                                        />
                                                    </div>
                                                </div>
                                                <div className="fm-field" style={{ margin: 0 }}>
                                                    <label className="fm-label" style={{ fontSize: 11 }}>Special Instructions (Optional notes for DMS)</label>
                                                    <input
                                                        className="fm-input"
                                                        value={newDeliveryForm.specialInstructions}
                                                        onChange={e => setNewDeliveryForm(prev => ({ ...prev, specialInstructions: e.target.value }))}
                                                        placeholder="e.g. Fragile documents, call recipient upon arrival"
                                                        style={{ fontSize: 12 }}
                                                    />
                                                </div>
                                            </div>
                                        </div>
                                    )}
                                </div>
                                <div className="fm-col">
                                    <div className="fm-section fm-section-card">
                                        <h5 className="fm-section-title">Assignment Scope</h5>
                                        <div className="fm-field">
                                            <label className="fm-label">Scope <span style={{ color: 'var(--status-failed, #ee5d50)' }}>*</span></label>
                                            <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                                                {['SingleEmployee', 'Department'].map(scope => (
                                                    <label key={scope} onClick={() => setNewTaskForm(p => ({
                                                        ...p, assignmentScope: scope, assignedDepartmentId: '',
                                                        assignedTo: '', assignedUserIds: [],
                                                    }))}
                                                        style={{
                                                            flex: 1, padding: '8px 10px', borderRadius: 8, cursor: 'pointer', textAlign: 'center',
                                                            fontSize: 12, fontWeight: 600, border: `2px solid ${newTaskForm.assignmentScope === scope ? 'var(--primary)' : 'var(--border)'}`,
                                                            background: newTaskForm.assignmentScope === scope ? 'rgba(67,24,255,0.06)' : '#fff',
                                                            color: newTaskForm.assignmentScope === scope ? 'var(--primary)' : 'var(--text-secondary)',
                                                        }}
                                                    >
                                                        <input type="radio" name="scope" value={scope}
                                                            checked={newTaskForm.assignmentScope === scope}
                                                            onChange={() => { }} style={{ display: 'none' }} />
                                                        {scope === 'SingleEmployee' ? 'Single' : 'Department'}
                                                    </label>
                                                ))}
                                            </div>
                                            {newTaskErrors.assignmentScope && (
                                                <span style={{ fontSize: 11, color: 'var(--status-failed, #ee5d50)', display: 'flex', alignItems: 'center', gap: 4, marginTop: 4 }}>
                                                    <AlertCircle size={11} />{newTaskErrors.assignmentScope}
                                                </span>
                                            )}
                                        </div>
                                        {newTaskForm.assignmentScope === 'Department' && (
                                            <div className="fm-field">
                                                <label className="fm-label">Target Department <span style={{ color: 'var(--status-failed, #ee5d50)' }}>*</span></label>
                                                <select className="fm-input"
                                                    value={newTaskForm.assignedDepartmentId}
                                                    onChange={e => setNewTaskForm(p => ({ ...p, assignedDepartmentId: e.target.value }))}
                                                >
                                                    <option value="">Select department</option>
                                                    {departments.map(d => (
                                                        <option key={d.id} value={d.id}>{d.name}</option>
                                                    ))}
                                                </select>
                                                {newTaskErrors.assignedDepartmentId && (
                                                    <span style={{ fontSize: 11, color: 'var(--status-failed, #ee5d50)', display: 'flex', alignItems: 'center', gap: 4, marginTop: 4 }}>
                                                        <AlertCircle size={11} />{newTaskErrors.assignedDepartmentId}
                                                    </span>
                                                )}
                                            </div>
                                        )}

                                        {newTaskForm.assignmentScope === 'SingleEmployee' && (
                                            <div className="fm-field" style={{ marginTop: 10 }}>
                                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                                                    <label className="fm-label" style={{ margin: 0 }}>Assign To <span style={{ color: 'var(--status-failed, #ee5d50)' }}>*</span></label>
                                                    <button
                                                        type="button"
                                                        className="evaluate-suitability-btn"
                                                        onClick={handleNewTaskEvaluateSuitability}
                                                        disabled={newTaskEvaluatingSuitability}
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
                                                            cursor: newTaskEvaluatingSuitability ? 'not-allowed' : 'pointer',
                                                        }}
                                                    >
                                                        {newTaskEvaluatingSuitability ? (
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
                                                {newTaskRecommendation && (
                                                    <div className="emp-picker-rec-banner" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '6px 10px', background: 'linear-gradient(135deg, rgba(0,169,157,0.06), rgba(0,169,157,0.02))', border: '1px solid rgba(0,169,157,0.15)', borderRadius: 6, marginBottom: 8, fontSize: 12 }}>
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                                            <Lightbulb size={12} />
                                                            <span>Recommended: <strong style={{ color: 'var(--primary)' }}>{newTaskRecommendation.employeeName}</strong> {newTaskRecommendation.rank ? `(Rank #${newTaskRecommendation.rank})` : ''} — {newTaskRecommendation.reason}</span>
                                                        </div>
                                                        <button
                                                            type="button"
                                                            onClick={() => setNewTaskForm(p => ({ ...p, assignedTo: newTaskRecommendation.accountId }))}
                                                            style={{
                                                                background: 'none',
                                                                border: '1px solid currentColor',
                                                                borderRadius: 4,
                                                                padding: '2px 8px',
                                                                fontSize: 11,
                                                                fontWeight: 600,
                                                                cursor: 'pointer',
                                                                color: 'inherit',
                                                                flexShrink: 0,
                                                            }}
                                                        >
                                                            Assign
                                                        </button>
                                                    </div>
                                                )}

                                                {/* Cascading Filters for New Task Single Employee */}
                                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 8 }}>
                                                    <div>
                                                        <label style={{ fontSize: 10, fontWeight: 700, color: 'var(--text-secondary)', display: 'block', marginBottom: 2 }}>
                                                            Filter by Department
                                                        </label>
                                                        <select
                                                            className="fm-select"
                                                            style={{ fontSize: 12, padding: '5px 8px' }}
                                                            value={newTaskFilterDeptId}
                                                            onChange={e => {
                                                                const dId = e.target.value;
                                                                setNewTaskFilterDeptId(dId);
                                                                setNewTaskFilterTeamId('');
                                                                if (newTaskForm.assignedTo) {
                                                                    const emp = newTaskEligibleEmployees.find(x => x.accountId === newTaskForm.assignedTo);
                                                                    if (dId && emp && emp.departmentId !== dId) {
                                                                        setNewTaskForm(p => ({ ...p, assignedTo: '' }));
                                                                    }
                                                                }
                                                            }}
                                                        >
                                                            <option value="">All Departments ({departments.length})</option>
                                                            {departments.map(d => (
                                                                <option key={d.id} value={d.id}>{d.name}</option>
                                                            ))}
                                                        </select>
                                                    </div>
                                                    <div>
                                                        <label style={{ fontSize: 10, fontWeight: 700, color: 'var(--text-secondary)', display: 'block', marginBottom: 2 }}>
                                                            Filter by Team
                                                        </label>
                                                        <select
                                                            className="fm-select"
                                                            style={{ fontSize: 12, padding: '5px 8px' }}
                                                            value={newTaskFilterTeamId}
                                                            onChange={e => {
                                                                const tId = e.target.value;
                                                                setNewTaskFilterTeamId(tId);
                                                                if (newTaskForm.assignedTo && tId) {
                                                                    const emp = newTaskEligibleEmployees.find(x => x.accountId === newTaskForm.assignedTo);
                                                                    const teamObj = managerTeams.find(t => t.id === tId);
                                                                    if (emp && emp.teamId !== tId && !teamObj?.memberIds?.includes(emp.accountId) && !teamObj?.memberNames?.some(n => n.toLowerCase() === emp.employeeName.toLowerCase())) {
                                                                        setNewTaskForm(p => ({ ...p, assignedTo: '' }));
                                                                    }
                                                                }
                                                            }}
                                                        >
                                                            <option value="">All Teams</option>
                                                            {managerTeams
                                                                .filter(t => !newTaskFilterDeptId || t.departmentId === newTaskFilterDeptId)
                                                                .map(t => (
                                                                    <option key={t.id} value={t.id}>{t.name}</option>
                                                                ))}
                                                        </select>
                                                    </div>
                                                </div>

                                                <input type="text" className="emp-picker-search" placeholder="Search employees…" value={newTaskSingleSearch}
                                                    onChange={e => setNewTaskSingleSearch(e.target.value)} />
                                                {(() => {
                                                    const filtered = newTaskEligibleEmployees.filter(e => {
                                                        if (newTaskFilterDeptId && e.departmentId !== newTaskFilterDeptId) return false;
                                                        if (newTaskFilterTeamId) {
                                                            const teamObj = managerTeams.find(t => t.id === newTaskFilterTeamId);
                                                            const matchTeam = e.teamId === newTaskFilterTeamId || teamObj?.memberIds?.includes(e.accountId) || teamObj?.memberNames?.some(n => n.toLowerCase() === e.employeeName.toLowerCase());
                                                            if (!matchTeam) return false;
                                                        }
                                                        if (newTaskSingleSearch && !(e.employeeName || '').toLowerCase().includes(newTaskSingleSearch.toLowerCase())) return false;
                                                        return true;
                                                    }).sort((a, b) => {
                                                        const recId = newTaskRecommendation?.accountId;
                                                        if (recId) {
                                                            if (a.accountId === recId && b.accountId !== recId) return -1;
                                                            if (b.accountId === recId && a.accountId !== recId) return 1;
                                                        }
                                                        const aiA = newTaskSuitabilityRanks[a.accountId];
                                                        const aiB = newTaskSuitabilityRanks[b.accountId];
                                                        if (!aiA && !aiB) return 0;
                                                        if (!aiA) return 1;
                                                        if (!aiB) return -1;
                                                        if (aiA.rank !== undefined && aiB.rank !== undefined && aiA.rank !== aiB.rank) {
                                                            return aiA.rank - aiB.rank;
                                                        }
                                                        return (aiB.score ?? 0) - (aiA.score ?? 0);
                                                    });

                                                    return filtered.length > 0 ? (
                                                        <div className="emp-picker-list">
                                                            {filtered.map(e => {
                                                                const isSelected = newTaskForm.assignedTo === e.accountId;
                                                                const disabled = !e.isAvailable;
                                                                const recInfo = newTaskSuitabilityRanks[e.accountId];
                                                                const isRecommended = newTaskRecommendation?.accountId === e.accountId;
                                                                const status = e.availabilityStatus || 'Unknown';
                                                                const statusDot = e.isAvailable ? 'active' : status === 'Offline' ? 'offline' : 'leave';
                                                                return (
                                                                    <div key={e.accountId}
                                                                        className={`emp-picker-row${isSelected ? ' selected' : ''}${isRecommended && !isSelected ? ' recommended' : ''}${disabled ? ' disabled' : ''}`}
                                                                        onClick={() => { if (disabled) return; setNewTaskForm(p => ({ ...p, assignedTo: e.accountId })); }}
                                                                    >
                                                                        <input type="radio" name="newTaskAssignee" className="emp-picker-radio" checked={isSelected} disabled={disabled} onChange={() => { }} />
                                                                        <div className="emp-picker-info">
                                                                            <span className="emp-picker-name">{e.employeeName || `ID: ${e.accountId || '?'}`}</span>
                                                                            <div className="emp-picker-meta">
                                                                                <span className={`emp-picker-dot ${statusDot}`} />
                                                                                <span>{status}</span>
                                                                                <span>{typeof e.workload === 'number' ? e.workload : 0} tasks</span>
                                                                                {e.department && <span style={{ opacity: 0.8 }}>• {e.department}</span>}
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
                                                        <div className="emp-picker-empty">No eligible employees found matching filters.</div>
                                                    );
                                                })()}
                                                {newTaskErrors.assignedTo && (
                                                    <span style={{ fontSize: 11, color: 'var(--status-failed, #ee5d50)', display: 'flex', alignItems: 'center', gap: 4, marginTop: 4 }}>
                                                        <AlertCircle size={11} />{newTaskErrors.assignedTo}
                                                    </span>
                                                )}
                                            </div>
                                        )}
                                    </div>

                                    {newEnableDelivery ? attachmentAndVisibility : (
                                        <div className="fm-section" style={{ border: '1px solid var(--border, #e2e8f0)', borderRadius: 8, padding: 12, background: 'var(--bg-input, #f8fafc)' }}>
                                            <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontWeight: 600, fontSize: 13, color: 'var(--text-primary)', margin: 0 }}>
                                                <input
                                                    type="checkbox"
                                                    checked={newEnableDelivery}
                                                    onChange={e => {
                                                        const checked = e.target.checked;
                                                        setNewEnableDelivery(checked);
                                                        if (checked && !newDeliveryForm.packageDescription) {
                                                            setNewDeliveryForm(prev => ({ ...prev, packageDescription: newTaskForm.title }));
                                                        }
                                                    }}
                                                />
                                                <Truck size={15} color="var(--primary, #0284c7)" />
                                                <span>Require Delivery via DMS (Auto-Generate Waybill)</span>
                                            </label>
                                            <p style={{ margin: '3px 0 0 24px', fontSize: 11, color: 'var(--text-secondary)' }}>
                                                Attach recipient drop-off address and parcel details for automatic DMS dispatch upon completion.
                                            </p>
                                        </div>
                                    )}
                                </div>
                            </div>
                        </div>
                    </FormModal>
                );
            })()}

            {/* ── Task Created Success Modal ── */}
            {createdTaskSuccess && (
                <FormModal
                    isOpen={true}
                    onClose={() => setCreatedTaskSuccess(null)}
                    title="Task Created Successfully"
                    subtitle="Operational task has been recorded and assigned in STARS."
                    size="md"
                    footer={
                        <button
                            type="button"
                            className="btn btn-primary"
                            style={{ width: '100%', padding: '11px 0', fontSize: 13.5, fontWeight: 600 }}
                            onClick={() => setCreatedTaskSuccess(null)}
                        >
                            Done
                        </button>
                    }
                >
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 12, background: 'rgba(5, 150, 105, 0.08)', border: '1px solid rgba(5, 150, 105, 0.25)', borderRadius: 10, padding: '12px 16px' }}>
                            <CheckCircle2 size={24} color="#059669" style={{ flexShrink: 0 }} />
                            <div>
                                <div style={{ fontWeight: 700, color: 'var(--text-primary)', fontSize: 13.5 }}>Task Successfully Created</div>
                                <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Assignees have been notified and operational tracking is now active.</div>
                            </div>
                        </div>

                        <div style={{ background: 'var(--bg-input, #f8fafc)', borderRadius: 10, border: '1px solid var(--border, #e2e8f0)', padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: 10 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                                <span style={{ color: 'var(--text-secondary)' }}>Task Title</span>
                                <strong style={{ textAlign: 'right', maxWidth: 280, wordBreak: 'break-word', color: 'var(--text-primary)' }}>{createdTaskSuccess.title}</strong>
                            </div>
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
                    </div>
                </FormModal>
            )}

            {/* ── Edit Task Modal ── */}
            {tmEditingTask && (
                <FormModal
                    isOpen={true}
                    onClose={() => setTmEditingTask(null)}
                    title="Edit Task"
                    subtitle="Update the task details below."
                    apiError={editApiError}
                    onSubmit={handleManagerEditSave}
                    isSubmitting={editSubmitting}
                    size="xl"
                    submitLabel="Save Changes"
                >
                    <div className="mgr-modal-hierarchy fm-two-col">
                        <div className="fm-col">
                            <div className="fm-section fm-section-card">
                                <h5 className="fm-section-title">Task Information</h5>
                                <div className="fm-field">
                                    <label className="fm-label">Task Title <span style={{ color: 'var(--status-failed, #ee5d50)' }}>*</span></label>
                                    <input
                                        className="fm-input"
                                        value={editForm.title}
                                        onChange={e => setEditForm(p => ({ ...p, title: e.target.value }))}
                                        maxLength={150}
                                        placeholder="Enter task title"
                                    />
                                    {editErrors.title && (
                                        <span style={{ fontSize: 11, color: 'var(--status-failed, #ee5d50)', display: 'flex', alignItems: 'center', gap: 4, marginTop: 4 }}>
                                            <AlertCircle size={11} />{editErrors.title}
                                        </span>
                                    )}
                                </div>
                                <div className="fm-field">
                                    <label className="fm-label">Description <span style={{ color: 'var(--status-failed, #ee5d50)' }}>*</span></label>
                                    <textarea
                                        className="fm-input"
                                        rows={4}
                                        value={editForm.description}
                                        onChange={e => setEditForm(p => ({ ...p, description: e.target.value }))}
                                        maxLength={2000}
                                        placeholder="Describe the task…"
                                    />
                                    {editErrors.description && (
                                        <span style={{ fontSize: 11, color: 'var(--status-failed, #ee5d50)', display: 'flex', alignItems: 'center', gap: 4, marginTop: 4 }}>
                                            <AlertCircle size={11} />{editErrors.description}
                                        </span>
                                    )}
                                </div>
                            </div>

                            <div className="fm-section fm-section-card">
                                <h5 className="fm-section-title">Schedule &amp; Priority</h5>
                                <div className="fm-field-grid">
                                    <div className="fm-field">
                                        <label className="fm-label">Priority <span style={{ color: 'var(--status-failed, #ee5d50)' }}>*</span></label>
                                        <select
                                            className="fm-select"
                                            value={editForm.priority}
                                            onChange={e => {
                                                const val = e.target.value;
                                                const range = getPriorityDeadlineRange(val);
                                                let newDl = editForm.deadline;
                                                if (val === 'Urgent') {
                                                    newDl = range.min;
                                                } else if (range.max && editForm.deadline && new Date(editForm.deadline) > new Date(range.max)) {
                                                    newDl = range.max;
                                                }
                                                setEditForm(p => ({ ...p, priority: val, deadline: newDl }));
                                            }}
                                        >
                                            <option value="">Select priority</option>
                                            <option value="Low">🟢 Low</option>
                                            <option value="Medium">🟡 Medium</option>
                                            <option value="High">🟠 High</option>
                                            <option value="Urgent">🔴 Urgent</option>
                                        </select>
                                        {editErrors.priority && (
                                            <span style={{ fontSize: 11, color: 'var(--status-failed, #ee5d50)', display: 'flex', alignItems: 'center', gap: 4, marginTop: 4 }}>
                                                <AlertCircle size={11} />{editErrors.priority}
                                            </span>
                                        )}
                                        {!editErrors.priority && editForm.priority === 'Urgent' && (
                                            <span style={{ fontSize: 11, color: '#7c1d1d', marginTop: 3, display: 'flex', alignItems: 'center', gap: 4 }}>
                                                <Lock size={11} /> Urgent — deadline auto-set to 24h (SLA enforced)
                                            </span>
                                        )}
                                    </div>
                                    <div className="fm-field">
                                        {(() => {
                                            const range = getPriorityDeadlineRange(editForm.priority);
                                            const quickPicks = getQuickPickOptions(editForm.priority);
                                            const locked = editForm.priority === 'Urgent' || (tmEditingTask?.isSLALocked ?? false);
                                            return (
                                                <>
                                                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                                                        <label className="fm-label" style={{ marginBottom: 0 }}>
                                                            Deadline <span style={{ color: 'var(--status-failed, #ee5d50)' }}>*</span>
                                                            {locked && (
                                                                <span style={{ marginLeft: 6, fontSize: 10, fontWeight: 700, color: '#7c1d1d', background: '#fef2f2', padding: '1px 6px', borderRadius: 4, display: 'inline-flex', alignItems: 'center', gap: 3, verticalAlign: 'middle' }}>
                                                                    <Lock size={10} /> SLA LOCKED
                                                                </span>
                                                            )}
                                                        </label>
                                                        {range.maxLabel && (
                                                            <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--primary, #0284c7)', background: 'rgba(2,132,199,0.08)', padding: '1px 6px', borderRadius: 4 }}>
                                                                Max: {range.maxLabel}
                                                            </span>
                                                        )}
                                                    </div>
                                                    <input
                                                        type="datetime-local"
                                                        className="fm-input"
                                                        value={editForm.deadline}
                                                        onChange={e => setEditForm(p => ({ ...p, deadline: e.target.value }))}
                                                        disabled={locked}
                                                        min={range.min}
                                                        max={range.max}
                                                        style={locked ? { background: '#f1f5f9', cursor: 'not-allowed', opacity: 0.7, marginTop: 4 } : { marginTop: 4 }}
                                                    />
                                                    {quickPicks.length > 0 && !locked && (
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 4, flexWrap: 'wrap' }}>
                                                            <span style={{ fontSize: 10, color: 'var(--text-secondary, #64748b)', fontWeight: 600 }}>Quick Pick:</span>
                                                            {quickPicks.map(qp => (
                                                                <button
                                                                    key={qp.label}
                                                                    type="button"
                                                                    onClick={() => setEditForm(p => ({ ...p, deadline: qp.value }))}
                                                                    style={{
                                                                        fontSize: 10,
                                                                        fontWeight: 600,
                                                                        padding: '2px 6px',
                                                                        borderRadius: 4,
                                                                        border: '1px solid var(--border, #e2e8f0)',
                                                                        background: editForm.deadline === qp.value ? 'var(--primary, #0284c7)' : 'var(--bg-surface, #fff)',
                                                                        color: editForm.deadline === qp.value ? '#fff' : 'var(--text-secondary, #64748b)',
                                                                        cursor: 'pointer'
                                                                    }}
                                                                >
                                                                    {qp.label}
                                                                </button>
                                                            ))}
                                                        </div>
                                                    )}
                                                    {editErrors.deadline && (
                                                        <span style={{ fontSize: 11, color: 'var(--status-failed, #ee5d50)', display: 'flex', alignItems: 'center', gap: 4, marginTop: 4 }}>
                                                            <AlertCircle size={11} />{editErrors.deadline}
                                                        </span>
                                                    )}
                                                </>
                                            );
                                        })()}
                                    </div>
                                </div>
                            </div>
                        </div>
                        <div className="fm-col">
                            <div className="fm-section fm-section-card">
                                <h5 className="fm-section-title">Assignment Scope</h5>
                                <div className="fm-field">
                                    <label className="fm-label">Scope <span style={{ color: 'var(--status-failed, #ee5d50)' }}>*</span></label>
                                    <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                                        {['SingleEmployee', 'Department'].map(scope => (
                                            <label key={scope} onClick={() => setEditForm(p => ({
                                                ...p, assignmentScope: scope, assignedDepartmentId: '',
                                                assignedTo: '', assignedUserIds: [],
                                            }))}
                                                className={`mgr-scope-option${editForm.assignmentScope === scope ? ' active' : ''}`}
                                            >
                                                <input type="radio" name="editScope" value={scope}
                                                    checked={editForm.assignmentScope === scope}
                                                    onChange={() => { }} style={{ display: 'none' }} />
                                                {scope === 'SingleEmployee' ? 'Single' : 'Department'}
                                            </label>
                                        ))}
                                    </div>
                                </div>
                                {editForm.assignmentScope === 'Department' && (
                                    <div className="fm-field">
                                        <label className="fm-label">Target Department <span style={{ color: 'var(--status-failed, #ee5d50)' }}>*</span></label>
                                        <select className="fm-input"
                                            value={editForm.assignedDepartmentId}
                                            onChange={e => setEditForm(p => ({ ...p, assignedDepartmentId: e.target.value }))}
                                        >
                                            <option value="">Select department</option>
                                            {departments.map(d => (
                                                <option key={d.id} value={d.id}>{d.name}</option>
                                            ))}
                                        </select>
                                    </div>
                                )}

                                {editForm.assignmentScope === 'SingleEmployee' && (
                                    <div className="fm-field" style={{ marginTop: 10 }}>
                                        <label className="fm-label">Assign To <span style={{ color: 'var(--status-failed, #ee5d50)' }}>*</span></label>
                                        {editTaskRecommendation && (
                                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 10px', background: 'linear-gradient(135deg, rgba(0,169,157,0.06), rgba(0,169,157,0.02))', border: '1px solid rgba(0,169,157,0.15)', borderRadius: 6, marginBottom: 8, fontSize: 12 }}>
                                                <Lightbulb size={12} />
                                                <span>Recommended: <strong style={{ color: 'var(--primary)' }}>{editTaskRecommendation.employeeName}</strong> — {editTaskRecommendation.reason}</span>
                                            </div>
                                        )}

                                        {/* Cascading Filters for Edit Task Single Employee */}
                                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 8 }}>
                                            <div>
                                                <label style={{ fontSize: 10, fontWeight: 700, color: 'var(--text-secondary)', display: 'block', marginBottom: 2 }}>
                                                    Filter by Department
                                                </label>
                                                <select
                                                    className="fm-select"
                                                    style={{ fontSize: 12, padding: '5px 8px' }}
                                                    value={editTaskFilterDeptId}
                                                    onChange={e => {
                                                        const dId = e.target.value;
                                                        setEditTaskFilterDeptId(dId);
                                                        setEditTaskFilterTeamId('');
                                                        if (editForm.assignedTo) {
                                                            const emp = editEligibleEmployees.find(x => x.accountId === editForm.assignedTo);
                                                            if (dId && emp && emp.departmentId !== dId) {
                                                                setEditForm(p => ({ ...p, assignedTo: '' }));
                                                            }
                                                        }
                                                    }}
                                                >
                                                    <option value="">All Departments ({departments.length})</option>
                                                    {departments.map(d => (
                                                        <option key={d.id} value={d.id}>{d.name}</option>
                                                    ))}
                                                </select>
                                            </div>
                                            <div>
                                                <label style={{ fontSize: 10, fontWeight: 700, color: 'var(--text-secondary)', display: 'block', marginBottom: 2 }}>
                                                    Filter by Team
                                                </label>
                                                <select
                                                    className="fm-select"
                                                    style={{ fontSize: 12, padding: '5px 8px' }}
                                                    value={editTaskFilterTeamId}
                                                    onChange={e => {
                                                        const tId = e.target.value;
                                                        setEditTaskFilterTeamId(tId);
                                                        if (editForm.assignedTo && tId) {
                                                            const emp = editEligibleEmployees.find(x => x.accountId === editForm.assignedTo);
                                                            const teamObj = managerTeams.find(t => t.id === tId);
                                                            if (emp && emp.teamId !== tId && !teamObj?.memberIds?.includes(emp.accountId) && !teamObj?.memberNames?.some(n => n.toLowerCase() === emp.employeeName.toLowerCase())) {
                                                                setEditForm(p => ({ ...p, assignedTo: '' }));
                                                            }
                                                        }
                                                    }}
                                                >
                                                    <option value="">All Teams</option>
                                                    {managerTeams
                                                        .filter(t => !editTaskFilterDeptId || t.departmentId === editTaskFilterDeptId)
                                                        .map(t => (
                                                            <option key={t.id} value={t.id}>{t.name}</option>
                                                        ))}
                                                </select>
                                            </div>
                                        </div>

                                        <input type="text" className="emp-picker-search" placeholder="Search employees…" value={editTaskSingleSearch}
                                            onChange={e => setEditTaskSingleSearch(e.target.value)} />
                                        {(() => {
                                            const filtered = editEligibleEmployees.filter(e => {
                                                if (editTaskFilterDeptId && e.departmentId !== editTaskFilterDeptId) return false;
                                                if (editTaskFilterTeamId) {
                                                    const teamObj = managerTeams.find(t => t.id === editTaskFilterTeamId);
                                                    const matchTeam = e.teamId === editTaskFilterTeamId || teamObj?.memberIds?.includes(e.accountId) || teamObj?.memberNames?.some(n => n.toLowerCase() === e.employeeName.toLowerCase());
                                                    if (!matchTeam) return false;
                                                }
                                                if (editTaskSingleSearch && !(e.employeeName || '').toLowerCase().includes(editTaskSingleSearch.toLowerCase())) return false;
                                                return true;
                                            }).sort((a, b) => {
                                                const recId = editTaskRecommendation?.accountId;
                                                if (!recId) return 0;
                                                if (a.accountId === recId && b.accountId !== recId) return -1;
                                                if (b.accountId === recId && a.accountId !== recId) return 1;
                                                return 0;
                                            });

                                            return filtered.length > 0 ? (
                                                <div className="emp-picker-list">
                                                    {filtered.map(e => {
                                                        const isSelected = editForm.assignedTo === e.accountId;
                                                        const disabled = !e.isAvailable;
                                                        const isRecommended = editTaskRecommendation?.accountId === e.accountId;
                                                        const status = e.availabilityStatus || 'Unknown';
                                                        const statusDot = e.isAvailable ? 'active' : status === 'Offline' ? 'offline' : 'leave';
                                                        return (
                                                            <div key={e.accountId}
                                                                className={`emp-picker-row${isSelected ? ' selected' : ''}${isRecommended && !isSelected ? ' recommended' : ''}${disabled ? ' disabled' : ''}`}
                                                                onClick={() => { if (disabled) return; setEditForm(p => ({ ...p, assignedTo: e.accountId })); }}
                                                            >
                                                                <input type="radio" name="editTaskAssignee" className="emp-picker-radio" checked={isSelected} disabled={disabled} onChange={() => { }} />
                                                                <div className="emp-picker-info">
                                                                    <span className="emp-picker-name">{e.employeeName || `ID: ${e.accountId || '?'}`}</span>
                                                                    <div className="emp-picker-meta">
                                                                        <span className={`emp-picker-dot ${statusDot}`} />
                                                                        <span>{status}</span>
                                                                        <span>{typeof e.workload === 'number' ? e.workload : 0} tasks</span>
                                                                        {e.department && <span style={{ opacity: 0.8 }}>• {e.department}</span>}
                                                                    </div>
                                                                </div>
                                                                {isRecommended && <span className="emp-picker-tag best">Best pick</span>}
                                                                {isSelected && <span className="emp-picker-tag selected-tag"><CheckCircle2 size={11} /> Selected</span>}
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            ) : (
                                                <div className="emp-picker-empty">No eligible employees found matching filters.</div>
                                            );
                                        })()}
                                    </div>
                                )}

                                {newTaskForm.assignmentScope === 'Team' && (
                                    <div className="fm-field" style={{ marginTop: 10 }}>
                                        <label className="fm-label">Select Team Members <span style={{ color: 'var(--status-failed, #ee5d50)' }}>*</span></label>
                                        {editTaskRecommendation && (
                                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 10px', background: 'linear-gradient(135deg, rgba(0,169,157,0.06), rgba(0,169,157,0.02))', border: '1px solid rgba(0,169,157,0.15)', borderRadius: 6, marginBottom: 8, fontSize: 12 }}>
                                                <Lightbulb size={12} />
                                                <span>Recommended: <strong style={{ color: 'var(--primary)' }}>{editTaskRecommendation.employeeName}</strong> — {editTaskRecommendation.reason}</span>
                                            </div>
                                        )}
                                        <input type="text" className="emp-picker-search" placeholder="Search employees…" value={editTaskTeamSearch}
                                            onChange={e => setEditTaskTeamSearch(e.target.value)} />
                                        {editEligibleEmployees.length > 0 ? (
                                            <div className="emp-picker-list">
                                                {(editTaskTeamSearch ? editEligibleEmployees.filter(e => (e.employeeName || '').toLowerCase().includes(editTaskTeamSearch.toLowerCase())) : editEligibleEmployees).map(e => {
                                                    const selected = editForm.assignedUserIds.includes(e.accountId);
                                                    const disabled = !e.isAvailable;
                                                    const status = e.availabilityStatus || 'Unknown';
                                                    const statusDot = e.isAvailable ? 'active' : status === 'Offline' ? 'offline' : 'leave';
                                                    return (
                                                        <div key={e.accountId}
                                                            className={`emp-picker-row${selected ? ' selected' : ''}${disabled ? ' disabled' : ''}`}
                                                            onClick={() => {
                                                                if (disabled) return;
                                                                setEditForm(p => ({
                                                                    ...p,
                                                                    assignedUserIds: selected ? p.assignedUserIds.filter(id => id !== e.accountId) : [...p.assignedUserIds, e.accountId],
                                                                }));
                                                            }}
                                                        >
                                                            <input type="checkbox" className="emp-picker-checkbox" checked={selected} disabled={disabled} onChange={() => { }} />
                                                            <div className="emp-picker-info">
                                                                <span className="emp-picker-name">{e.employeeName || `ID: ${e.accountId || '?'}`}</span>
                                                                <div className="emp-picker-meta">
                                                                    <span className={`emp-picker-dot ${statusDot}`} />
                                                                    <span>{status}</span>
                                                                    <span>{typeof e.workload === 'number' ? e.workload : 0} tasks</span>
                                                                </div>
                                                            </div>
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        ) : (
                                            <div className="emp-picker-empty">No eligible employees found.</div>
                                        )}
                                        {editForm.assignedUserIds.length > 0 && (
                                            <span className="emp-picker-confirm"><CheckCircle2 size={12} /> {editForm.assignedUserIds.length} team member(s) selected</span>
                                        )}
                                    </div>
                                )}
                            </div>

                            {/* ── Supporting Document (Edit) ── */}
                            <div className="fm-section fm-section-card">
                                <h5 className="fm-section-title">Attachment</h5>
                                <div className="fm-field">
                                    <label className="fm-label">Supporting Document <span style={{ fontSize: 11, color: '#94a3b8', fontWeight: 400 }}>(optional) — select one or more files</span></label>
                                    {editForm.supportingEvidenceUrl && editTaskSupportingEvidence.length === 0 && (
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4, padding: '8px 12px', background: 'rgba(0,169,157,0.04)', border: '1px solid rgba(0,169,157,0.15)', borderRadius: 8, marginBottom: 8 }}>
                                            <span style={{ fontSize: 12, color: 'var(--primary)', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                                {(editForm.supportingEvidenceUrl.split('/').pop() || '').replace(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}_/i, '')}
                                            </span>
                                        </div>
                                    )}
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4 }}>
                                        <input ref={editTaskFileRef} type="file" multiple accept=".pdf,.docx,.xlsx,.jpg,.jpeg,.png"
                                            onChange={e => {
                                                const files = Array.from(e.target.files ?? []);
                                                if (editTaskFileRef.current) editTaskFileRef.current.value = '';
                                                if (files.length === 0) return;
                                                const allowed = ['pdf', 'docx', 'xlsx', 'jpg', 'jpeg', 'png'];
                                                for (const file of files) {
                                                    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
                                                    if (!allowed.includes(ext)) { setEditApiError('Invalid file format. Allowed: PDF, DOCX, XLSX, JPG, PNG.'); return; }
                                                    if (file.size > 20 * 1024 * 1024) { setEditApiError('File size must not exceed 20MB.'); return; }
                                                }
                                                setEditApiError('');
                                                setEditTaskSupportingEvidence(files);
                                            }}
                                            style={{ flex: 1, fontSize: 13 }} />
                                        {editTaskSupportingEvidence.length > 0 && (
                                            <button type="button" onClick={() => { setEditTaskSupportingEvidence([]); if (editTaskFileRef.current) editTaskFileRef.current.value = ''; }}
                                                style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#ee5d50', padding: 4 }}>
                                                <X size={14} />
                                            </button>
                                        )}
                                    </div>
                                    {editTaskSupportingEvidence.length > 0 && (
                                        <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
                                            {editTaskSupportingEvidence.map((file, idx) => (
                                                <div key={`${file.name}-${idx}`} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', background: 'rgba(0,169,157,0.05)', border: '1px solid rgba(0,169,157,0.18)', borderRadius: 6 }}>
                                                    <span style={{ fontSize: 11, color: 'var(--status-active)', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                                        ✓ {file.name} ({(file.size / 1024 / 1024).toFixed(1)} MB)
                                                    </span>
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            const next = editTaskSupportingEvidence.filter((_, i) => i !== idx);
                                                            setEditTaskSupportingEvidence(next);
                                                        }}
                                                        style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#ee5d50', padding: 2 }}
                                                        aria-label={`Remove ${file.name}`}
                                                    >
                                                        <X size={14} />
                                                    </button>
                                                </div>
                                            ))}
                                            <span style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>
                                                {editTaskSupportingEvidence.length} file{editTaskSupportingEvidence.length === 1 ? '' : 's'} selected — uploaded after the task is saved.
                                            </span>
                                        </div>
                                    )}
                                </div>
                            </div>

                            <div className="fm-section fm-section-card">
                                <h5 className="fm-section-title">Visibility</h5>
                                <label className={`conf-card${editForm.isConfidential ? ' active' : ''}`}>
                                    <input type="checkbox" checked={editForm.isConfidential}
                                        onChange={e => setEditForm(p => ({ ...p, isConfidential: e.target.checked }))} />
                                    <div className="conf-card-body">
                                        <div className="conf-label-row">
                                            <span className="conf-icon">
                                                <Lock size={14} color={editForm.isConfidential ? '#ee5d50' : 'var(--text-secondary)'} />
                                            </span>
                                            <span className="conf-title">Confidential Task</span>
                                            {editForm.isConfidential && <span className="conf-badge">Restricted</span>}
                                        </div>
                                        <span className="conf-desc">
                                            {editForm.isConfidential ? (
                                                <>Only <strong>Coordinators</strong> &amp; <strong>Manager</strong> can view this task</>
                                            ) : (
                                                'Restrict visibility to Coordinators and Manager only'
                                            )}
                                        </span>
                                    </div>
                                </label>
                            </div>
                        </div>
                    </div>
                </FormModal>
            )}
        </div>
    );
}
