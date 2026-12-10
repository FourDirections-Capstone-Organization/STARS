import { useEffect, useState, useRef } from 'react';
import {
    User,
    Phone,
    Shield,
    Hash,
    CheckCircle2,
    AlertCircle,
    Loader2,
    Pencil,
    Save,
    X,
    ClipboardList,
    ToggleLeft,
    ToggleRight,
    Archive,
    ChevronLeft,
    Eye,
    EyeOff,
    Lock,
    KeyRound,
    Mail,
    Download,
    FileText,
    Clock,
    Package,
    Truck,
    Activity,
    Lightbulb,
    Building,
    Briefcase,
    Calendar,
    Maximize2,
    Minimize2,
} from 'lucide-react';
import './EmployeeDetailPanel.css';
import { useToast } from '../../../components/Toast/Toast';
import FormModal from '../../../components/FormModal/FormModal';
import ConfirmationModal from '../../../components/ConfirmationModal/ConfirmationModal';
import { SystemAccessConfigCard, DepartmentOption, JobPositionOption, getRolesForPosition, getFomsRoleForPosition, getDmsRoleForPosition } from '../../../components/SystemAccessConfigCard/SystemAccessConfigCard';
import { ManagerPasswordGateModal } from '../../../components/ManagerPasswordGateModal/ManagerPasswordGateModal';
import DataTable from '../../../components/ui/DataTable';
import Pagination from '../../../components/ui/Pagination';
import api from '../../../api';
import { autoCorrectEmail, cleanEmail } from '../../../utils/emailHelper';
import { getTabAuthItem } from '../../../components/Auth/authRedirect';

interface ConfirmModalState {
    isOpen: boolean;
    variant: 'neutral' | 'danger' | 'warning' | 'info' | 'success';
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
    onConfirm: () => {},
};

// ─── Types ────────────────────────────────────────────────────────────────────

interface RecentEmployee {
    employeeNumber: string;
    employeeName: string;
    firstName?: string;
    middleName?: string;
    lastName?: string;
    suffix?: string;
    contactNumber: string;
    role: string;
    accountStatus: string;
    lockoutReason?: string | null;
    failedLoginAttempts?: number;
    presenceStatus?: string;
    email?: string;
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
    attachments?: Array<{
        employeeAttachmentId: string;
        fileName: string;
        fileUrl: string;
        contentType: string;
        fileSize: number;
    }>;
}

interface DeliveryRecord {
    deliveryId: string;
    trackingNumber: string;
    recipient: string;
    destination: string;
    status: string;
    deliveredAt: string | null;
    assignedAt: string;
}

interface ActivityLog {
    id: number;
    description: string;
    timestamp: string;
    activityType?: string;
    actorName?: string;
    actorRole?: string;
    targetEntity?: string;
    oldValue?: string | null;
    newValue?: string | null;
}

interface RecommendationRecord {
    id: string;
    taskTitle: string;
    coordinatorName: string;
    category: string;
    notes: string;
    createdAt: string;
}

const REC_CATEGORY_LABELS: Record<number, string> = {
    0: 'Timeliness',
    1: 'Work Quality',
    2: 'Communication',
    3: 'Other',
};

// ─── Constants & Helpers ──────────────────────────────────────────────────────

const ROLES = [
    'Manager',
    'Coordinator',
    'Dispatcher',
    'Encoder',
    'Courier',
    'Accountant',
];

const toBackendRole = (role: string) => {
    const roleMap: Record<string, number> = {
        Manager: 0, Coordinator: 1, Dispatcher: 2,
        Encoder: 3, Courier: 4, Accountant: 5,
        'Courier/Driver': 4,
        'System Admin': 0, 'Operations Admin': 0, 'Operations Employee': 1,
    };
    return roleMap[role] ?? 3;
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

const fmtDate = (d: string | null) => {
    if (!d) return '—';
    return new Date(d).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
    });
};

const fmtDateTime = (d: string | null) => {
    if (!d) return '—';
    const date = new Date(d);
    if (isNaN(date.getTime())) return '—';
    return date.toLocaleString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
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
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 11, fontFamily: 'monospace', whiteSpace: 'nowrap' }}>
            {oldValue ? <span title={String(oldValue)}>Old: {fmtChangeValue(oldValue)}</span> : null}
            {newValue ? <span title={String(newValue)}>New: {fmtChangeValue(newValue)}</span> : null}
        </div>
    );
};

const deliveryStatusClass = (s: string) => {
    const map: Record<string, string> = {
        delivered: 'ds-delivered',
        'in-transit': 'ds-transit',
        pending: 'ds-pending',
        failed: 'ds-failed',
        returned: 'ds-returned',
    };
    return map[s?.toLowerCase()] ?? 'ds-pending';
};

function Skeleton({ w = '100%', h = 16 }: { w?: string | number; h?: number }) {
    return <div className="skel" style={{ width: w, height: h }} />;
}

// ─── Edit Modal ───────────────────────────────────────────────────────────────

interface EditModalProps {
    profile: RecentEmployee;
    onClose: () => void;
    onSaved: (updated: RecentEmployee) => void;
    rolesList?: string[];
}

function EditProfileModal({ profile, onClose, onSaved, rolesList }: EditModalProps) {
    const parseSystems = (systemsStr?: string, systemsArr?: string[]): string[] => {
        if (systemsArr && systemsArr.length > 0) return systemsArr;
        if (!systemsStr) return ['STARS'];
        const parts = systemsStr.split(',').map(s => s.trim().toUpperCase()).filter(Boolean);
        return parts.length > 0 ? parts : ['STARS'];
    };

    const initialSystems = parseSystems(profile.allowedSystems, profile.targetSystems);

    const [form, setForm] = useState({
        firstName: profile.firstName ?? '',
        middleName: profile.middleName ?? '',
        lastName: profile.lastName ?? '',
        suffix: profile.suffix ?? '',
        contactNumber: profile.contactNumber,
        role: toDisplayRole(profile.role),
        accountStatus: profile.accountStatus,
        email: profile.email ?? '',
        targetSystems: initialSystems,
        departmentId: profile.departmentId ?? '',
        jobPositionId: profile.jobPositionId ?? '',
        dmsRole: profile.dmsRole || 'Encoder',
        dmsAreas: profile.dmsAreas && profile.dmsAreas.length > 0 ? profile.dmsAreas : ['Manila'],
        fomsRole: profile.fomsRole || 'Accountant',
    });

    const [departments, setDepartments] = useState<DepartmentOption[]>([]);
    const [jobPositions, setJobPositions] = useState<JobPositionOption[]>([]);
    const [availableRoles, setAvailableRoles] = useState<string[]>(['Manager', 'Coordinator', 'Dispatcher', 'Encoder', 'Courier', 'Accountant']);
    const [loadingOrg, setLoadingOrg] = useState(true);
    const [isSystemCardCollapsed, setIsSystemCardCollapsed] = useState(false);
    const [errors, setErrors] = useState<Record<string, string | undefined>>({});

    const [submitting, setSubmitting] = useState(false);
    const [apiError, setApiError] = useState('');
    const { success, error } = useToast();

    // Two-stage confirmation states
    const [reviewModalOpen, setReviewModalOpen] = useState(false);
    const [gateModalOpen, setGateModalOpen] = useState(false);

    const [initialSnapshot, setInitialSnapshot] = useState({
        firstName: profile.firstName ?? '',
        middleName: profile.middleName ?? '',
        lastName: profile.lastName ?? '',
        suffix: profile.suffix ?? '',
        contactNumber: profile.contactNumber,
        role: toDisplayRole(profile.role),
        accountStatus: profile.accountStatus,
        email: profile.email ?? '',
        targetSystems: initialSystems,
        departmentId: profile.departmentId ?? '',
        jobPositionId: profile.jobPositionId ?? '',
        dmsRole: profile.dmsRole || 'Encoder',
        dmsAreas: profile.dmsAreas && profile.dmsAreas.length > 0 ? profile.dmsAreas : ['Manila'],
        fomsRole: profile.fomsRole || 'Accountant',
    });

    const isDirty = JSON.stringify(form) !== JSON.stringify(initialSnapshot);

    useEffect(() => {
        let isMounted = true;
        const loadOrgAndDetails = async () => {
            setLoadingOrg(true);
            try {
                const [uRes, dRes, pRes, rRes] = await Promise.all([
                    api.get(`/api/User/employee-number/${encodeURIComponent(profile.employeeNumber)}`),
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
                        firstName: uData.firstName ?? profile.firstName ?? '',
                        middleName: uData.middleName ?? profile.middleName ?? '',
                        lastName: uData.lastName ?? profile.lastName ?? '',
                        suffix: uData.suffix ?? profile.suffix ?? '',
                        contactNumber: uData.contactNumber ?? profile.contactNumber ?? '',
                        role: toDisplayRole(uData.role) || toDisplayRole(profile.role),
                        accountStatus: uData.accountStatus ?? (uData.isArchived ? 'Archived' : (uData.isDeactivated ? 'Deactivated' : (uData.isActive ? 'Active' : 'Inactive'))),
                        email: uData.email ?? profile.email ?? '',
                        targetSystems: loadedSystems,
                        departmentId: uData.departmentId ?? profile.departmentId ?? '',
                        jobPositionId: uData.jobPositionId ?? profile.jobPositionId ?? '',
                        dmsRole: uData.dmsRole || profile.dmsRole || 'Encoder',
                        dmsAreas: dmsAreasList.length > 0 ? dmsAreasList : ['Manila'],
                        fomsRole: uData.fomsRole || profile.fomsRole || 'Accountant',
                    };

                    setForm(loadedForm);
                    setInitialSnapshot(loadedForm);
                }
            } catch (err) {
                console.error('Error fetching employee full profile / org info:', err);
            } finally {
                if (isMounted) setLoadingOrg(false);
            }
        };

        loadOrgAndDetails();
        return () => { isMounted = false; };
    }, [profile.employeeNumber]);

    const handleClose = () => {
        onClose();
    };

    const validatePanelField = (key: keyof typeof form, value: string): string | undefined => {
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

    const setField = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
        const value = e.target.value;
        setForm(prev => ({ ...prev, [key]: value }));
        setApiError('');
        const fieldErr = validatePanelField(key, value);
        setErrors(prev => ({ ...prev, [key]: fieldErr }));
    };

    const doSave = async () => {
        setSubmitting(true);
        try {
            let userId = profile.id;
            if (!userId) {
                const lookupRes = await api.get(`/api/User/employee-number/${encodeURIComponent(profile.employeeNumber)}`);
                const lookupData = lookupRes.data;
                userId = lookupData?.data?.id ?? lookupData?.id;
            }
            if (!userId) throw new Error('Employee not found.');

            const statusChanged = form.accountStatus !== profile.accountStatus;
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

            await api.put(`/api/User/${userId}`, payload);

            if (statusChanged && form.accountStatus !== 'Active') {
                if (form.accountStatus === 'Archived') {
                    await api.patch(`/api/User/${userId}/archive`);
                } else {
                    await api.patch(`/api/User/${userId}/deactivate`);
                }
            }

            if (isStars) {
                const newRoleVal = toBackendRole(form.role);
                const oldRoleVal = typeof profile.role === 'number' ? profile.role : parseInt(profile.role, 10);
                if (newRoleVal !== oldRoleVal) {
                    await api.patch(`/api/Role/user/${userId}/role`, { newRole: newRoleVal, reason: 'Role updated via admin panel' });
                }
            }

            const deptObj = departments.find(d => (d.departmentId ?? d.id) === form.departmentId);
            const posObj = jobPositions.find(p => (p.jobPositionId ?? p.id) === form.jobPositionId);
            const newEmployeeName = [form.firstName.trim(), form.middleName.trim(), form.lastName.trim(), form.suffix.trim()].filter(Boolean).join(' ');

            onSaved({
                ...profile,
                firstName: form.firstName.trim(),
                middleName: form.middleName.trim(),
                lastName: form.lastName.trim(),
                suffix: form.suffix.trim(),
                employeeName: newEmployeeName || form.lastName.trim(),
                contactNumber: form.contactNumber,
                role: String(isStars ? toBackendRole(form.role) : profile.role),
                accountStatus: form.accountStatus,
                email: cleanMail,
                departmentName: deptObj?.name || profile.departmentName,
                departmentId: form.departmentId,
                jobPositionId: form.jobPositionId,
                jobPositionName: posObj?.name,
                allowedSystems: form.targetSystems.join(','),
                targetSystems: form.targetSystems,
                dmsRole: form.dmsRole,
                dmsAreas: form.dmsAreas,
                fomsRole: form.fomsRole,
            });
            success('Employee and system access updated successfully!');
            onClose();
        } catch (err: any) {
            const msg = err?.response?.data?.message || err.message;
            error(msg ?? 'Something went wrong.');
            setApiError(msg ?? 'Something went wrong.');
        } finally {
            setSubmitting(false);
            setReviewModalOpen(false);
            setGateModalOpen(false);
        }
    };

    const handleStartSave = () => {
        const errs: Record<string, string | undefined> = {};
        const firstErr = validatePanelField('firstName', form.firstName);
        if (firstErr) errs.firstName = firstErr;
        const middleErr = validatePanelField('middleName', form.middleName);
        if (middleErr) errs.middleName = middleErr;
        const lastErr = validatePanelField('lastName', form.lastName);
        if (lastErr) errs.lastName = lastErr;
        const contactErr = validatePanelField('contactNumber', form.contactNumber);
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

    const addedSystems = form.targetSystems.filter(s => !initialSnapshot.targetSystems.includes(s));
    const removedSystems = initialSnapshot.targetSystems.filter(s => !form.targetSystems.includes(s));
    const hasSystemRemovals = removedSystems.length > 0;
    const statusChanged = form.accountStatus !== initialSnapshot.accountStatus;

    const infoCard = {
        avatarText: [form.firstName, form.lastName].filter(Boolean).join(' ') || '?',
        title: [form.firstName, form.middleName, form.lastName, form.suffix].filter(Boolean).join(' ') || 'Employee',
        subtitle: `Employee No. ${profile.employeeNumber}`,
        badgeText: form.accountStatus ?? 'Active',
        badgeStatus: form.accountStatus ?? 'Active'
    };

    return (
        <>
            <FormModal
                isOpen={true}
                onClose={handleClose}
                title="Edit Employee & System Access"
                subtitle={`Manage credentials, operational platforms, and roles for ${profile.employeeName}`}
                infoCard={infoCard}
                apiError={apiError}
                onSubmit={handleStartSave}
                isSubmitting={submitting}
                size="xl"
                confirmOnCancel={true}
                dirty={isDirty}
            >
                <div className="mgr-modal-hierarchy" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: 18, alignItems: 'start' }}>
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

                <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                    <div className="fm-section" style={{ margin: 0, padding: 16, borderRadius: 12, border: '1px solid var(--border, #E2E8F0)', background: 'var(--s1, #F7F9FF)' }}>
                        <h5 className="fm-section-title">Personal Information</h5>
                        <div className="fm-field-grid">
                            <div className="fm-field">
                                <label className="fm-label">First Name <span style={{ color: 'var(--status-failed)' }}>*</span></label>
                                <input type="text" value={form.firstName} onChange={setField('firstName')} className="fm-input" maxLength={50} placeholder="e.g. Juan" />
                                {errors.firstName && <span style={{ fontSize: 11, color: 'var(--status-failed)', marginTop: 4 }}>{errors.firstName}</span>}
                            </div>
                            <div className="fm-field">
                                <label className="fm-label">Middle Initial <span className="optional">(optional)</span></label>
                                <input type="text" value={form.middleName} onChange={setField('middleName')} className="fm-input" maxLength={50} placeholder="e.g. S" />
                                {errors.middleName && <span style={{ fontSize: 11, color: 'var(--status-failed)', marginTop: 4 }}>{errors.middleName}</span>}
                            </div>
                            <div className="fm-field">
                                <label className="fm-label">Last Name <span style={{ color: 'var(--status-failed)' }}>*</span></label>
                                <input type="text" value={form.lastName} onChange={setField('lastName')} className="fm-input" maxLength={50} placeholder="e.g. Dela Cruz" />
                                {errors.lastName && <span style={{ fontSize: 11, color: 'var(--status-failed)', marginTop: 4 }}>{errors.lastName}</span>}
                            </div>
                            <div className="fm-field">
                                <label className="fm-label">Suffix <span className="optional">(optional)</span></label>
                                <input type="text" value={form.suffix} onChange={setField('suffix')} className="fm-input" maxLength={10} placeholder="e.g. Jr., III" />
                            </div>
                            <div className="fm-field">
                                <label className="fm-label">Email</label>
                                <input
                                    type="email"
                                    value={form.email}
                                    onChange={setField('email')}
                                    onBlur={() => {
                                        const corrected = autoCorrectEmail(form.email);
                                        if (corrected.wasCorrected) {
                                            setForm(prev => ({ ...prev, email: corrected.email }));
                                        }
                                    }}
                                    className="fm-input"
                                />
                            </div>
                            <div className="fm-field">
                                <label className="fm-label">Contact Number <span style={{ color: 'var(--status-failed)' }}>*</span></label>
                                <input type="tel" value={form.contactNumber} onChange={setField('contactNumber')} className="fm-input" maxLength={11} placeholder="e.g. 09123456789" />
                                {errors.contactNumber && <span style={{ fontSize: 11, color: 'var(--status-failed)', marginTop: 4 }}>{errors.contactNumber}</span>}
                            </div>
                        </div>
                    </div>

                    <div className="fm-section" style={{ margin: 0, padding: 16, borderRadius: 12, border: '1px solid var(--border, #E2E8F0)', background: 'var(--s0, #FFFFFF)' }}>
                        <h5 className="fm-section-title">Account Status</h5>
                        <div className="fm-field-grid">
                            <div className="fm-field">
                                <label className="fm-label">Account Status</label>
                                <select value={form.accountStatus} onChange={setField('accountStatus')} className="fm-select">
                                    <option value="Active">Active</option>
                                    <option value="Inactive">Inactive</option>
                                    <option value="Deactivated">Deactivated</option>
                                    <option value="Archived">Archived</option>
                                    {profile.accountStatus === 'On Leave' && <option value="On Leave">On Leave</option>}
                                    {profile.accountStatus === 'Emergency Overriden' && <option value="Emergency Overriden">Emergency Overriden</option>}
                                </select>
                            </div>
                        </div>
                    </div>
                </div>
                </div>
            </FormModal>

            {/* Stage 1: Review Changes & Audit Safety Notice Modal */}
            <ConfirmationModal
                isOpen={reviewModalOpen}
                variant={hasSystemRemovals || (statusChanged && form.accountStatus !== 'Active') ? 'warning' : 'info'}
                title="Review Account & System Access Changes"
                description={
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                        <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)' }}>
                            Please review the requested changes for <strong>{[form.firstName, form.lastName].filter(Boolean).join(' ') || profile.employeeName}</strong> before authorizing.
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
                title="Authorize Account & System Changes"
                subtitle={`Enter your manager password to authorize and apply the changes for ${[form.firstName, form.lastName].filter(Boolean).join(' ') || profile.employeeName}.`}
                confirmLabel="Verify & Save"
            />
        </>
    );
}

// ─── Main Panel Component ────────────────────────────────────────────────────

interface AssignedTaskItem {
    id?: string;
    taskId?: string;
    name?: string;
    title?: string;
    taskTitle?: string;
    taskNumber?: string;
    taskStatus?: string;
    status?: string;
    priority?: string;
    dueDate?: string;
    deadline?: string;
    assignedEmployee?: string;
    assignedEmployeeNumber?: string;
    assignedTo?: string;
    assignee?: { id?: string; name?: string };
    assignees?: Array<{ id?: string; name?: string }>;
}

interface EmployeeDetailPanelProps {
    employee: RecentEmployee;
    initialSection?: 'overview' | 'tasks' | 'activity' | 'recommendations';
    tasks?: AssignedTaskItem[];
    onViewTask?: (taskId: string, task?: AssignedTaskItem) => void;
    onBack: () => void;
    onEmployeeUpdated: (updated: RecentEmployee) => void;
    rolesList?: string[];
}

export default function EmployeeDetailPanel({
    employee,
    initialSection = 'overview',
    tasks = [],
    onViewTask,
    onBack,
    onEmployeeUpdated,
    rolesList,
}: EmployeeDetailPanelProps) {
    const [profile, setProfile] = useState<RecentEmployee>(employee);
    const [activityLogs, setActivityLogs] = useState<ActivityLog[]>([]);
    const [activityLogPage, setActivityLogPage] = useState(1);
    const activityLogPageSize = 10;

    const [loadingLogs, setLoadingLogs] = useState(true);
    const [showEdit, setShowEdit] = useState(false);
    const [deleting, setDeleting] = useState(false);
    const [activeSection, setActiveSection] = useState<'overview' | 'tasks' | 'activity' | 'recommendations'>(initialSection);
    const [isRecordsExpanded, setIsRecordsExpanded] = useState(false);
    const [taskSearch, setTaskSearch] = useState('');
    const [taskPage, setTaskPage] = useState(1);
    const TASK_PAGE_SIZE = 10;
    const [deliveries, setDeliveries] = useState<DeliveryRecord[]>([]);
    const [loadingDeliveries, setLoadingDeliveries] = useState(false);
    const [recommendations, setRecommendations] = useState<RecommendationRecord[]>([]);
    const [recLoading, setRecLoading] = useState(false);
    const [recPage, setRecPage] = useState(1);
    const [recTotalPages, setRecTotalPages] = useState(1);
    const [recTotalCount, setRecTotalCount] = useState(0);
    const REC_PAGE_SIZE = 6;
    const { success, error } = useToast();
    const [confirmModal, setConfirmModal] = useState<ConfirmModalState>(CONFIRM_CLOSED);
    const [resendCooldown, setResendCooldown] = useState<number>(0);
    const [sendingVerification, setSendingVerification] = useState(false);
    const cooldownKey = `stars_verification_cooldown_${profile.employeeNumber}`;

    const [credCooldown, setCredCooldown] = useState<number>(0);
    const [sendingCredentials, setSendingCredentials] = useState(false);
    const credCooldownKey = `stars_credentials_cooldown_${profile.employeeNumber}`;

    // [TEMPORARY - FOR TESTING ONLY - REMOVE BEFORE PRODUCTION]
    const [showTempEmailModal, setShowTempEmailModal] = useState(false);
    const [tempNewEmail, setTempNewEmail] = useState('');
    const [tempEmailError, setTempEmailError] = useState('');
    const [savingTempEmail, setSavingTempEmail] = useState(false);
    // [/TEMPORARY]

    useEffect(() => {
        const savedUntil = Number(sessionStorage.getItem(cooldownKey) || 0);
        const remaining = Math.max(0, Math.ceil((savedUntil - Date.now()) / 1000));
        if (remaining > 0) {
            setResendCooldown(remaining);
        } else {
            setResendCooldown(0);
        }
    }, [profile.employeeNumber, cooldownKey]);

    useEffect(() => {
        if (resendCooldown <= 0) return;
        const timer = setInterval(() => {
            setResendCooldown(prev => {
                const next = prev - 1;
                if (next <= 0) {
                    sessionStorage.removeItem(cooldownKey);
                    return 0;
                }
                return next;
            });
        }, 1000);
        return () => clearInterval(timer);
    }, [resendCooldown, cooldownKey]);

    const handleSendVerification = async () => {
        if (profile.isEmailVerified || resendCooldown > 0 || sendingVerification) return;
        setSendingVerification(true);
        try {
            const emailToSend = cleanEmail(profile.email || '');
            const userId = await resolveUserId();
            const res = await api.post(`/api/email-verification/admin-resend/${userId}`);
            const data = res.data;
            if (!data.isSuccess) {
                throw new Error(data.message || 'Failed to send verification email.');
            }
            if (emailToSend && emailToSend !== profile.email) {
                const updated = { ...profile, email: emailToSend };
                setProfile(updated);
                onEmployeeUpdated(updated);
            }
            success(data.message || `Verification email sent to ${emailToSend || profile.employeeName}.`);
            setResendCooldown(60);
            sessionStorage.setItem(cooldownKey, String(Date.now() + 60000));
        } catch (err: any) {
            const msg = err?.response?.data?.message || err.message || 'Failed to send verification email.';
            if (/already verified/i.test(msg)) {
                const updated = { ...profile, isEmailVerified: true };
                setProfile(updated);
                onEmployeeUpdated(updated);
            }
            error(msg);
            const match = msg.match(/(\d+)\s*second/i);
            if (match) {
                const sec = parseInt(match[1], 10);
                if (sec > 0) {
                    setResendCooldown(sec);
                    sessionStorage.setItem(cooldownKey, String(Date.now() + sec * 1000));
                }
            }
        } finally {
            setSendingVerification(false);
        }
    };

    useEffect(() => {
        const savedUntil = Number(sessionStorage.getItem(credCooldownKey) || 0);
        const remaining = Math.max(0, Math.ceil((savedUntil - Date.now()) / 1000));
        setCredCooldown(remaining > 0 ? remaining : 0);
    }, [profile.employeeNumber, credCooldownKey]);

    useEffect(() => {
        if (credCooldown <= 0) return;
        const timer = setInterval(() => {
            setCredCooldown(prev => {
                const next = prev - 1;
                if (next <= 0) {
                    sessionStorage.removeItem(credCooldownKey);
                    return 0;
                }
                return next;
            });
        }, 1000);
        return () => clearInterval(timer);
    }, [credCooldown, credCooldownKey]);

    const resolveUserId = async (): Promise<string> => {
        if (profile.id) return profile.id;
        const lookupRes = await api.get(`/api/User/employee-number/${encodeURIComponent(profile.employeeNumber)}`);
        const lookupData = lookupRes.data;
        const userId = lookupData?.data?.id ?? lookupData?.id;
        if (!userId) throw new Error('Employee not found.');
        return userId;
    };

    const handleResendCredentials = () => {
        // Verify-first: the backend refuses credentials for unverified accounts,
        // which receive them automatically once they verify their email.
        if (profile.isEmailVerified !== true || credCooldown > 0 || sendingCredentials) return;
        setConfirmModal({
            isOpen: true,
            variant: 'info',
            title: 'Resend Temporary Login Credentials',
            description: `Generate a new temporary password and email it to ${profile.email || profile.employeeName}? The temporary password expires in 24 hours, and any active sessions for this user will be revoked.`,
            confirmLabel: 'Send Credentials',
            cancelLabel: 'Cancel',
            onConfirm: async () => {
                setConfirmModal(CONFIRM_CLOSED);
                setSendingCredentials(true);
                try {
                    const userId = await resolveUserId();
                    const res = await api.post(`/api/User/${userId}/resend-credentials`);
                    const data = res.data;
                    if (!data.isSuccess) {
                        throw new Error(data.message || 'Failed to resend login credentials.');
                    }
                    success(data.message || `Temporary login credentials sent to ${profile.email || profile.employeeName}.`);
                    setCredCooldown(60);
                    sessionStorage.setItem(credCooldownKey, String(Date.now() + 60000));
                } catch (err: any) {
                    const msg = err?.response?.data?.message || err.message || 'Failed to resend login credentials.';
                    error(msg);
                    const match = msg.match(/(\d+)\s*second/i);
                    if (match) {
                        const sec = parseInt(match[1], 10);
                        if (sec > 0) {
                            setCredCooldown(sec);
                            sessionStorage.setItem(credCooldownKey, String(Date.now() + sec * 1000));
                        }
                    }
                } finally {
                    setSendingCredentials(false);
                }
            },
        });
    };

    // [TEMPORARY - FOR TESTING ONLY - REMOVE BEFORE PRODUCTION]
    const handleOpenTempEmailModal = () => {
        setTempNewEmail('');
        setTempEmailError('');
        setShowTempEmailModal(true);
    };

    const handleTempChangeEmail = async (e: React.FormEvent) => {
        e.preventDefault();
        const trimmed = cleanEmail(tempNewEmail);
        if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
            setTempEmailError('Please enter a valid email address (e.g. test-001@example.com).');
            return;
        }
        setSavingTempEmail(true);
        setTempEmailError('');
        try {
            const userId = await resolveUserId();
            const res = await api.patch(`/api/User/${userId}/temp-change-email`, { newEmail: trimmed });
            const data = res.data;
            if (!data.isSuccess) {
                throw new Error(data.message || 'Failed to update email.');
            }
            const updated = { ...profile, email: trimmed };
            setProfile(updated);
            onEmployeeUpdated(updated);
            setShowTempEmailModal(false);
            success(data.message || `Email updated to ${trimmed} (verification preserved).`);
        } catch (err: any) {
            setTempEmailError(err?.response?.data?.message || err.message || 'Failed to update email.');
        } finally {
            setSavingTempEmail(false);
        }
    };
    // [/TEMPORARY]

    // Sync active section if initialSection prop changes
    useEffect(() => {
        setActiveSection(initialSection);
    }, [initialSection]);

    // Sync profile state if employee prop changes
    useEffect(() => {
        setProfile(employee);
    }, [employee]);

    useEffect(() => {
        if (profile.accountStatus !== 'Deactivated' || profile.lockoutReason !== undefined) return;
        let isMounted = true;
        const fetchLockoutDetails = async () => {
            try {
                const res = profile.id
                    ? await api.get(`/api/User/${profile.id}`)
                    : await api.get(`/api/User/employee-number/${encodeURIComponent(profile.employeeNumber)}`);
                const uData = res.data?.data ?? res.data;
                if (isMounted && uData) {
                    setProfile((prev) => ({
                        ...prev,
                        lockoutReason: uData.lockoutReason ?? null,
                        failedLoginAttempts: uData.failedLoginAttempts ?? 0,
                    }));
                }
            } catch {
                // Non-fatal: keep existing profile state
            }
        };
        fetchLockoutDetails();
        return () => { isMounted = false; };
    }, [profile.employeeNumber, profile.id, profile.accountStatus, profile.lockoutReason]);

    // Fetch Activity Logs
    useEffect(() => {
        const fetchLogs = async () => {
            setLoadingLogs(true);
            try {
                // Look up user GUID only if not already present
                let userId = profile.id;
                if (!userId) {
                    const lookupRes = await api.get(`/api/User/employee-number/${encodeURIComponent(profile.employeeNumber)}`);
                    const lookupData = lookupRes.data;
                    userId = lookupData?.data?.id ?? lookupData?.id;
                }
                if (userId) {
                    const res = await api.get('/api/audit-logs', { userId, pageSize: 50 });
                    const json = res.data;
                    const items = json?.isSuccess && json?.data?.items ? json.data.items : [];
                    setActivityLogs(items.map((log: any) => ({
                        id: log.id ?? log.activityLogId,
                        description: log.description ?? '',
                        timestamp: log.timestamp ?? log.createdAt ?? '',
                        activityType: log.actionType ?? log.activityType ?? '',
                        actorName: log.actorName ?? '',
                        actorRole: log.actorRole ?? '',
                        targetEntity: log.targetEntity ?? '',
                        oldValue: log.oldValue ?? null,
                        newValue: log.newValue ?? null,
                    })));
                } else {
                    setActivityLogs([]);
                }
            } catch {
                setActivityLogs([]);
            } finally {
                setLoadingLogs(false);
            }
        };
        fetchLogs();
    }, [profile.employeeNumber]);

    // Reset to page 1 when viewing a different employee
    useEffect(() => {
        setRecPage(1);
    }, [profile.employeeNumber]);

    // Fetch Recommendation History
    useEffect(() => {
        const fetchRecommendations = async () => {
            setRecLoading(true);
            try {
                let userId = profile.id;
                if (!userId) {
                    const lookupRes = await api.get(`/api/User/employee-number/${encodeURIComponent(profile.employeeNumber)}`);
                    const lookupData = lookupRes.data;
                    userId = lookupData?.data?.id ?? lookupData?.id;
                }
                if (userId) {
                    const res = await api.get(`/api/users/${userId}/recommendations`, { pageNumber: recPage, pageSize: REC_PAGE_SIZE });
                    const json = res.data;
                    const d = json?.data;
                    const items = json?.isSuccess && Array.isArray(d?.items) ? d.items : [];
                    setRecommendations(items.map((r: any) => ({
                        id: r.id ?? r.recommendationId ?? '',
                        taskTitle: r.taskTitle ?? '',
                        coordinatorName: r.coordinatorName ?? '',
                        category: REC_CATEGORY_LABELS[r.category as number] ?? String(r.category ?? ''),
                        notes: r.notes ?? '',
                        createdAt: r.createdAt ?? '',
                    })));
                    setRecTotalPages(d?.totalPages || 1);
                    setRecTotalCount(d?.totalCount ?? items.length);
                } else {
                    setRecommendations([]);
                    setRecTotalPages(1);
                    setRecTotalCount(0);
                }
            } catch {
                setRecommendations([]);
                setRecTotalPages(1);
                setRecTotalCount(0);
            } finally {
                setRecLoading(false);
            }
        };
        fetchRecommendations();
    }, [profile.employeeNumber, recPage]);

    // Password gate helpers
    const [gatePassword, setGatePassword] = useState('');
    const [gateError, setGateError] = useState('');
    const [gateLoading, setGateLoading] = useState(false);
    const [showGatePassword, setShowGatePassword] = useState(false);
    const [gateConsent, setGateConsent] = useState(false);
    const gateConsentRef = useRef(false);
    const [pendingAction, setPendingAction] = useState<{ type: 'archive' | 'toggle'; nextStatus?: string } | null>(null);

    const showPasswordGate = (title: string, description: string, variant: 'danger' | 'warning' | 'info', action: { type: 'archive' | 'toggle'; nextStatus?: string }) => {
        setGatePassword('');
        setGateError('');
        setShowGatePassword(false);
        gateConsentRef.current = false;
        setPendingAction(action);
        setConfirmModal({
            isOpen: true,
            variant,
            title,
            description: (<> <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)' }}>{description}</p> </>),
            isLoading: false,
            confirmLabel: 'Verify & proceed',
            onConfirm: async () => {
                const isDeactivation = action.type === 'archive' || (action.type === 'toggle' && action.nextStatus !== 'Active');
                if (isDeactivation && !gateConsentRef.current) {
                    setGateError('You must agree to the archiving of historical data before deactivating.');
                    return;
                }
                const pw = (document.getElementById('gate-pw-input') as HTMLInputElement)?.value ?? gatePassword;
                if (!pw) { setGateError('Please enter your password.'); return; }
                setConfirmModal(prev => ({ ...prev, isLoading: true }));
                setGateError('');
                try {
                    const adminId = getTabAuthItem('employeeId') ?? '';
                    const verifyRes = await api.post('/api/Auth/verify-password', { employeeID: adminId, password: pw });
                    const verifyData = verifyRes.data;
                    if (!verifyData.isSuccess) { throw new Error(verifyData.message || verifyData.Message || 'Incorrect password.'); }
                    setConfirmModal(CONFIRM_CLOSED);
                    let userId = profile.id;
                    if (!userId) {
                        const lookupRes = await api.get(`/api/User/employee-number/${encodeURIComponent(profile.employeeNumber)}`);
                        const lookupData = lookupRes.data;
                        userId = lookupData?.data?.id ?? lookupData?.id;
                    }
                    if (!userId) throw new Error('Employee not found.');

                    if (action.type === 'archive') {
                        setDeleting(true);
                        try {
                            await api.patch(`/api/User/${userId}/archive`);
                            success(`Successfully archived ${profile.employeeName}.`);
                            const updatedProfile = { ...profile, accountStatus: 'Archived', isActive: false, isDeactivated: true, isArchived: true };
                            setProfile(updatedProfile);
                            onEmployeeUpdated(updatedProfile);
                        } catch (err: any) {
                            const msg = err?.response?.data?.message || err.message;
                            error(msg);
                        } finally {
                            setDeleting(false);
                        }
                    } else {
                        const next = action.nextStatus!;
                        const isActive = next === 'Active';
                        try {
                            await api.patch(`/api/User/${userId}/${isActive ? 'activate' : 'deactivate'}`);
                            const updatedProfile = {
                ...profile,
                accountStatus: next,
                ...(isActive ? { lockoutReason: null, failedLoginAttempts: 0 } : {}),
            };
                            setProfile(updatedProfile);
                            onEmployeeUpdated(updatedProfile);
                            success(`Successfully ${next === 'Active' ? 'activated' : 'deactivated'} ${profile.employeeName}.`);
                        } catch (err: any) {
                            const msg = err?.response?.data?.message || err.message;
                            error(msg);
                        }
                    }
                } catch (err: any) {
                    const msg = err?.response?.data?.message || err.message;
                    setGateError(msg ?? 'Incorrect password.');
                } finally {
                    setConfirmModal(prev => ({ ...prev, isLoading: false }));
                }
            },
        });
    };

    // Archive Employee
    const handleArchive = () => {
        showPasswordGate('Archive Employee Account', `Are you sure you want to archive ${profile.employeeName}? The account will be moved to an archived read-only state.`, 'warning', { type: 'archive' });
    };

    // Toggle status (Activate/Deactivate)
    const handleToggleStatus = () => {
        const isActive = ['Active', 'On Leave', 'Emergency Overriden'].includes(profile.accountStatus);
        const next = isActive ? 'Deactivated' : 'Active';
        showPasswordGate(`${next === 'Active' ? 'Activate' : 'Deactivate'} Employee`, `Are you sure you want to ${next === 'Deactivated' ? 'deactivate' : 'activate'} ${profile.employeeName}?`, 'warning', { type: 'toggle', nextStatus: next });
    };

    const norm = (s?: string) => (s || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const empFullName = norm(profile.employeeName);
    const empShortName = norm([profile.firstName, profile.lastName].filter(Boolean).join(' '));

    const employeeTasks = tasks.filter(t => {
        if (t.assignedEmployeeNumber && t.assignedEmployeeNumber === profile.employeeNumber) {
            return true;
        }
        const candidateNames = [
            t.assignedEmployee,
            t.assignee?.name,
            ...(Array.isArray(t.assignees) ? t.assignees.map(a => a.name) : []),
        ]
            .map(norm)
            .filter(Boolean);

        return candidateNames.some(
            n => (empFullName && n === empFullName) || (empShortName && n === empShortName)
        );
    });

    const completedCount = employeeTasks.filter(t => ['completed', 'done'].includes(norm(t.taskStatus || t.status))).length;
    const inProgressCount = employeeTasks.filter(t => ['in progress', 'in review'].includes(norm(t.taskStatus || t.status))).length;
    const pendingCount = employeeTasks.filter(t => ['to do', 'backlog', 'pending', 'overdue', 'for review', 'on hold'].includes(norm(t.taskStatus || t.status))).length;

    const filteredEmployeeTasks = taskSearch.trim()
        ? employeeTasks.filter(t => {
            const q = taskSearch.trim().toLowerCase();
            return (t.name || t.taskTitle || t.title || '').toLowerCase().includes(q) ||
                (t.taskStatus || t.status || '').toLowerCase().includes(q) ||
                (t.priority || '').toLowerCase().includes(q);
        })
        : employeeTasks;
    const taskTotalPages = Math.max(1, Math.ceil(filteredEmployeeTasks.length / TASK_PAGE_SIZE));
    const safeTaskPage = Math.min(taskPage, taskTotalPages);
    const pagedEmployeeTasks = filteredEmployeeTasks.slice((safeTaskPage - 1) * TASK_PAGE_SIZE, safeTaskPage * TASK_PAGE_SIZE);
    const recordsExpandedActive = isRecordsExpanded;

    return (
        <div className="ed-main" style={{ minHeight: 'calc(100vh - 84px)', display: 'flex', flexDirection: 'column' }}>
            {/* Compact back action row under GlobalHeader */}
            <div style={{ padding: '14px 24px 0', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <button className="ed-btn ed-btn-ghost" onClick={onBack} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 12px', fontSize: 13 }}>
                    <ChevronLeft size={16} /> Back to Employees
                </button>
            </div>

            {/* 3-Column One-View Workspace (expands to 1-column when record subtabs are expanded) */}
            <div className={`ed-workspace-grid${recordsExpandedActive ? ' ed-workspace-grid--expanded' : ''}`}>
                {/* ── Left Column: Profile Card + Account Access ── */}
                {!recordsExpandedActive && (
                <aside style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                    <div className="ed-profile-card">
                        <div className="ed-profile-top">
                            <div className="ed-profile-status-wrap">
                                <span className={`ed-status-pill ${profile.accountStatus.toLowerCase().replace(/\s+/g, '-')}`}>
                                    {profile.accountStatus}
                                </span>
                            </div>
                            <div className="ed-profile-avatar-lg">
                                {profile.employeeName.charAt(0).toUpperCase()}
                            </div>
                            <h2 className="ed-profile-name">{profile.employeeName}</h2>
                            <span className="ed-profile-id">{profile.employeeNumber}</span>
                        </div>

                        <div className="ed-profile-meta-list">
                            {[
                                { icon: Building, label: 'Department', value: profile.departmentName || '—' },
                                { icon: Shield, label: 'Role', value: toDisplayRole(profile.role) },
                                { icon: Mail, label: 'Email', value: profile.email || '—' },
                                { icon: Phone, label: 'Contact Number', value: profile.contactNumber || '—' },
                                { icon: Calendar, label: 'Hire Date', value: fmtDate(profile.hireDate ?? null) },
                            ].map(({ icon: Icon, label, value }) => (
                                <div key={label} className="ed-profile-meta-item">
                                    <span className="ed-profile-meta-icon"><Icon size={13} /></span>
                                    <div style={{ minWidth: 0, flex: 1 }}>
                                        <span className="ed-profile-meta-label">{label}</span>
                                        <span className="ed-profile-meta-value">{value}</span>
                                    </div>
                                </div>
                            ))}
                        </div>

                        {profile.accountStatus !== 'Archived' && (
                            <button
                                type="button"
                                className="btn btn-outline"
                                onClick={() => setShowEdit(true)}
                                style={{ width: '100%', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, marginTop: 4 }}
                            >
                                <Pencil size={14} /> Edit Employee
                            </button>
                        )}
                    </div>

                    {/* Account Access moved to Left Column to balance layout */}
                    <div className="ed-detail-section-card">
                        <div className="ed-detail-section-head">
                            <h4><Shield size={15} style={{ color: 'var(--info, #0284C7)' }} /> Account Access</h4>
                            {profile.accountStatus !== 'Archived' && (
                                <button type="button" className="ed-inline-edit-btn" onClick={() => setShowEdit(true)}>Edit</button>
                            )}
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                            <div className="ed-kv-row">
                                <span className="ed-kv-label">Authorized Systems</span>
                                <span className="ed-kv-val">{profile.allowedSystems || profile.targetSystems?.join(', ') || 'STARS'}</span>
                            </div>
                            <div className="ed-kv-row">
                                <span className="ed-kv-label">Account Status</span>
                                <span className={`ed-status-pill ${profile.accountStatus.toLowerCase().replace(/\s+/g, '-')}`}>
                                    {profile.accountStatus}
                                </span>
                            </div>
                            {profile.accountStatus === 'Deactivated' && profile.lockoutReason === 'FailedLoginAttempts' && (
                                <div className="ed-kv-row">
                                    <span className="ed-kv-label">Lockout Reason</span>
                                    <span style={{ fontSize: '0.78rem', fontWeight: 600, color: '#dc2626' }}>
                                        Locked ({profile.failedLoginAttempts || 3} Failed Login Attempts)
                                    </span>
                                </div>
                            )}
                        </div>
                    </div>
                </aside>
                )}

                {/* ── Center Column: Tabs + Overview / Section Content ── */}
                <div className="ed-center-col">
                    <div className="ed-tabs-bar">
                        {([
                            { key: 'overview', icon: User, label: 'Overview' },
                            { key: 'tasks', icon: ClipboardList, label: 'Tasks' },
                            { key: 'activity', icon: Activity, label: 'Activity Logs' },
                            { key: 'recommendations', icon: Lightbulb, label: 'Recommendations' },
                        ] as const).map(({ key, icon: Icon, label }) => (
                            <button
                                key={key}
                                type="button"
                                className={`ed-tab-pill ${activeSection === key ? 'active' : ''}`}
                                onClick={() => setActiveSection(key)}
                            >
                                <Icon size={13} /> {label}
                            </button>
                        ))}
                        <button
                            type="button"
                            className={`ed-tab-expand-btn${isRecordsExpanded ? ' active' : ''}`}
                            onClick={() => setIsRecordsExpanded(prev => !prev)}
                            title={isRecordsExpanded ? 'Compact view' : 'Expand view'}
                            aria-label={isRecordsExpanded ? 'Compact view' : 'Expand view'}
                        >
                            {isRecordsExpanded ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
                        </button>
                    </div>

                    {activeSection === 'overview' && (
                        <>
                            {/* Dark Navy Employee Summary Banner */}
                            <div className="ed-summary-banner">
                                <h3 className="ed-summary-banner-title">
                                    <Activity size={15} style={{ color: 'var(--teal, #00A99D)' }} /> Employee Summary
                                </h3>
                                <div className="ed-summary-kpi-grid">
                                    {[
                                        { label: 'Total Tasks', value: employeeTasks.length, icon: Package, color: '#60A5FA' },
                                        { label: 'Completed', value: completedCount, icon: CheckCircle2, color: '#34D399' },
                                        { label: 'In Progress', value: inProgressCount, icon: Clock, color: '#FBBF24' },
                                        { label: 'Pending', value: pendingCount, icon: AlertCircle, color: '#F87171' },
                                        { label: 'Activity Logs', value: activityLogs.length, icon: ClipboardList, color: '#A78BFA' },
                                    ].map(({ label, value, icon: KpiIcon, color }) => (
                                        <div key={label} className="ed-summary-kpi">
                                            <KpiIcon size={16} style={{ color }} />
                                            <span className="ed-summary-kpi-val">{value}</span>
                                            <span className="ed-summary-kpi-lbl">{label}</span>
                                        </div>
                                    ))}
                                </div>
                            </div>

                            {/* Personal Information */}
                            <div className="ed-detail-section-card">
                                <div className="ed-detail-section-head">
                                    <h4><User size={15} style={{ color: 'var(--navy, #1A2238)' }} /> Personal Information</h4>
                                    {profile.accountStatus !== 'Archived' && (
                                        <button type="button" className="ed-inline-edit-btn" onClick={() => setShowEdit(true)}>Edit</button>
                                    )}
                                </div>
                                <div className="ed-kv-grid">
                                    <div className="ed-kv-row"><span className="ed-kv-label">First Name</span><span className="ed-kv-val">{profile.firstName || '—'}</span></div>
                                    <div className="ed-kv-row">
                                        <span className="ed-kv-label">Email Address</span>
                                        <span className="ed-kv-val" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                            <span>{profile.email || '—'}</span>
                                            {/* [TEMPORARY - FOR TESTING ONLY - REMOVE BEFORE PRODUCTION] */}
                                            {profile.isEmailVerified === true && profile.accountStatus !== 'Archived' && (
                                                <button
                                                    type="button"
                                                    className="ed-inline-edit-btn"
                                                    style={{ color: '#B45309', borderColor: '#F59E0B', background: 'rgba(245, 158, 11, 0.1)' }}
                                                    onClick={handleOpenTempEmailModal}
                                                >
                                                    Change Email (Temp)
                                                </button>
                                            )}
                                            {/* [/TEMPORARY] */}
                                        </span>
                                    </div>
                                    <div className="ed-kv-row"><span className="ed-kv-label">Last Name</span><span className="ed-kv-val">{profile.lastName || '—'}</span></div>
                                    <div className="ed-kv-row"><span className="ed-kv-label">Contact Number</span><span className="ed-kv-val">{profile.contactNumber || '—'}</span></div>
                                    <div className="ed-kv-row"><span className="ed-kv-label">Middle Name</span><span className="ed-kv-val">{profile.middleName || '—'}</span></div>
                                    <div className="ed-kv-row"><span className="ed-kv-label">Suffix</span><span className="ed-kv-val">{profile.suffix || '—'}</span></div>
                                </div>
                            </div>

                            {/* Employment Details */}
                            <div className="ed-detail-section-card">
                                <div className="ed-detail-section-head">
                                    <h4><Briefcase size={15} style={{ color: 'var(--teal-dark, #007A72)' }} /> Employment Details</h4>
                                    {profile.accountStatus !== 'Archived' && (
                                        <button type="button" className="ed-inline-edit-btn" onClick={() => setShowEdit(true)}>Edit</button>
                                    )}
                                </div>
                                <div className="ed-kv-grid">
                                    <div className="ed-kv-row"><span className="ed-kv-label">Department</span><span className="ed-kv-val">{profile.departmentName || '—'}</span></div>
                                    <div className="ed-kv-row"><span className="ed-kv-label">Hire Date</span><span className="ed-kv-val">{fmtDate(profile.hireDate ?? null)}</span></div>
                                    <div className="ed-kv-row"><span className="ed-kv-label">Role</span><span className="ed-kv-val">{toDisplayRole(profile.role)}</span></div>
                                    <div className="ed-kv-row"><span className="ed-kv-label">Employee No.</span><span className="ed-kv-val">{profile.employeeNumber}</span></div>
                                    <div className="ed-kv-row"><span className="ed-kv-label">Employment Type</span><span className="ed-kv-val">{profile.employmentStatus || 'Regular'}</span></div>
                                </div>
                            </div>
                        </>
                    )}

                {activeSection === 'tasks' && (
                    <div className="ed-card">
                        <div className="ed-card-header">
                            <h3>
                                <ClipboardList size={15} /> Assigned Tasks — {profile.employeeName}
                            </h3>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <span className="ed-badge-count">{filteredEmployeeTasks.length} tasks</span>
                            </div>
                        </div>
                        {employeeTasks.length === 0 ? (
                            <div className="ed-empty" style={{ padding: '40px 24px' }}>
                                <ClipboardList size={28} style={{ opacity: 0.4, marginBottom: 8 }} />
                                <p style={{ fontSize: 13.5, color: 'var(--ts, var(--text-secondary))', marginBottom: 2 }}>
                                    No tasks assigned to {profile.employeeName} yet.
                                </p>
                            </div>
                        ) : (
                            <DataTable
                                searchQuery={taskSearch}
                                onSearchChange={val => { setTaskSearch(val); setTaskPage(1); }}
                                searchPlaceholder="Search tasks by title, status, or priority…"
                                headers={['Task Title', 'Status', 'Priority', 'Due Date']}
                                loading={false}
                                emptyMessage="No tasks match your search"
                                currentPage={safeTaskPage}
                                totalPages={taskTotalPages}
                                onPageChange={setTaskPage}
                                totalRecords={filteredEmployeeTasks.length}
                            >
                                {pagedEmployeeTasks.map((t, idx) => {
                                    const taskTitle = t.name || t.taskTitle || t.title || 'Untitled Task';
                                    const statusText = t.taskStatus || t.status || 'Pending';
                                    const priorityText = t.priority || 'Medium';
                                    const due = t.dueDate || t.deadline;
                                    const statusLower = statusText.toLowerCase();
                                    const priorityLower = priorityText.toLowerCase();
                                    const statusStyle = statusLower === 'completed' || statusLower === 'done'
                                        ? { background: 'var(--ok-bg, rgba(5,150,105,0.1))', color: 'var(--ok, #059669)' }
                                        : statusLower === 'in progress' || statusLower === 'in review'
                                            ? { background: 'var(--info-bg, rgba(2,132,199,0.1))', color: 'var(--info, #0284C7)' }
                                            : { background: 'var(--warn-bg, rgba(217,119,6,0.1))', color: 'var(--warn, #D97706)' };
                                    const priorityStyle = priorityLower === 'high' || priorityLower === 'urgent'
                                        ? { background: 'var(--err-bg, rgba(220,38,38,0.1))', color: 'var(--err, #DC2626)' }
                                        : priorityLower === 'medium'
                                            ? { background: 'var(--warn-bg, rgba(217,119,6,0.1))', color: 'var(--warn, #D97706)' }
                                            : { background: 'var(--s2, #F0F4FF)', color: 'var(--ts, #374151)' };
                                    return (
                                        <tr
                                            key={t.id || t.taskId || idx}
                                            onClick={() => {
                                                const id = t.taskId || t.id;
                                                if (id && onViewTask) onViewTask(id, t);
                                            }}
                                            style={{ cursor: onViewTask ? 'pointer' : undefined }}
                                        >
                                            <td style={{ fontSize: 13, fontWeight: 600, color: 'var(--tp, #0F172A)' }}>{taskTitle}</td>
                                            <td>
                                                <span style={{ ...statusStyle, fontSize: 11, fontWeight: 600, padding: '2px 9px', borderRadius: 999 }}>
                                                    {statusText}
                                                </span>
                                            </td>
                                            <td>
                                                <span style={{ ...priorityStyle, fontSize: 11, fontWeight: 600, padding: '2px 9px', borderRadius: 999 }}>
                                                    {priorityText}
                                                </span>
                                            </td>
                                            <td style={{ fontSize: 12.5, color: 'var(--tt, #6B7280)', whiteSpace: 'nowrap' }}>
                                                {fmtDate(due ?? null)}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </DataTable>
                        )}
                    </div>
                )}

                {activeSection === 'activity' && (
                    <div className="ed-card">
                        <div className="ed-card-header">
                            <h3>
                                <ClipboardList size={15} /> Activity Logs
                            </h3>
                            <span className="ed-badge-count">{activityLogs.length} entries</span>
                        </div>
                        {loadingLogs ? (
                            <div className="ed-empty">
                                <Loader2 size={22} className="spin" />
                                <p>Loading logs…</p>
                            </div>
                        ) : (
                            <DataTable
                                headers={['Date & Time', 'Action', 'Affected Employee / Entity', 'Description', 'Changes (Old → New)']}
                                loading={false}
                                emptyMessage="No activity logs found"
                                emptyIcon={<Activity size={24} />}
                                totalRecords={activityLogs.length}
                                currentPage={activityLogPage}
                                totalPages={Math.max(1, Math.ceil(activityLogs.length / activityLogPageSize))}
                                onPageChange={p => setActivityLogPage(p)}
                            >
                                {activityLogs
                                    .slice((activityLogPage - 1) * activityLogPageSize, activityLogPage * activityLogPageSize)
                                    .map(log => {
                                        const badge = getAuditBadgeStyle(log.activityType ?? '');
                                        return (
                                    <tr key={log.id}>
                                        <td style={{ fontSize: 12, color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                                            {fmtDateTime(log.timestamp)}
                                        </td>
                                        <td>
                                            <span style={{
                                                display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 10px', borderRadius: 999, fontSize: '0.72rem', fontWeight: 600,
                                                background: badge.background, color: badge.color,
                                            }}>
                                                {formatActionType(log.activityType)}
                                            </span>
                                        </td>
                                        <td style={{ fontSize: 13 }}>
                                            <div style={{ color: 'var(--text-primary)' }}>
                                                {[log.actorName, log.actorRole].filter(Boolean).join(', ') || '—'}
                                            </div>
                                            {log.targetEntity && (
                                                <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
                                                    Entity: {log.targetEntity}
                                                </div>
                                            )}
                                        </td>
                                        <td style={{ fontSize: 13, color: 'var(--text-primary)' }}>{log.description}</td>
                                        <td style={{ color: 'var(--text-primary)' }}>{renderChanges(log.oldValue, log.newValue)}</td>
                                    </tr>
                                        );
                                    })}
                            </DataTable>
                        )}
                    </div>
                )}

                {activeSection === 'recommendations' && (
                    <div className="ed-card">
                        <div className="ed-card-header">
                            <h3>
                                <Lightbulb size={15} /> Recommendation History
                            </h3>
                            <span className="ed-badge-count">{recTotalCount} entries</span>
                        </div>
                        {recLoading ? (
                            <div className="ed-empty">
                                <Loader2 size={22} className="spin" />
                                <p>Loading recommendations…</p>
                            </div>
                        ) : recommendations.length === 0 ? (
                            <div className="ed-empty">
                                <Lightbulb size={22} />
                                <p>No recommendations found</p>
                            </div>
                        ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 8 }}>
                                {recommendations.map(r => (
                                    <div key={r.id} style={{ padding: '12px 14px', background: 'var(--bg-main)', borderRadius: 10, border: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 6 }}>
                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                            <span style={{ fontSize: 10, fontWeight: 600, padding: '2px 8px', borderRadius: 999, background: 'rgba(67, 24, 255, 0.08)', color: 'var(--primary)', textTransform: 'uppercase', letterSpacing: 0.3 }}>
                                                {r.category}
                                            </span>
                                            <span style={{ fontSize: 10, color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                                                {r.createdAt ? fmtDateTime(r.createdAt) : ''}
                                            </span>
                                        </div>
                                        <div style={{ fontSize: 13, color: 'var(--text-primary)', lineHeight: 1.5 }}>{r.notes}</div>
                                        <div style={{ fontSize: 10, color: 'var(--text-secondary)', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                                            <span><User size={10} style={{ verticalAlign: 'middle', marginRight: 3 }} />{r.coordinatorName || '—'}</span>
                                            <span>·</span>
                                            <span>Task: {r.taskTitle || '—'}</span>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}
                        {!recLoading && recommendations.length > 0 && (
                            <div style={{ borderTop: '1px solid var(--border)', marginTop: 4, paddingTop: 8 }}>
                                <Pagination currentPage={recPage} totalPages={recTotalPages} onPageChange={setRecPage} />
                            </div>
                        )}
                    </div>
                )}

                </div>

                {/* ── Right Sidebar: Quick Actions & Recent Activity ── */}
                {!recordsExpandedActive && (
                <aside className="ed-right-col">
                    {profile.accountStatus !== 'Archived' && (
                        <div className="ed-side-card">
                            <div className="ed-side-card-head">
                                <h4><Shield size={15} style={{ color: 'var(--teal-dark, #007A72)' }} /> Quick Actions</h4>
                            </div>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                {!profile.isEmailVerified && (
                                    <button
                                        type="button"
                                        className="ed-quick-action-btn"
                                        onClick={handleSendVerification}
                                        disabled={resendCooldown > 0 || sendingVerification}
                                        title={resendCooldown > 0 ? `Please wait ${resendCooldown}s before sending another verification email` : 'Send verification email'}
                                    >
                                        {sendingVerification ? (
                                            <><Loader2 size={14} className="spin" /> Sending...</>
                                        ) : resendCooldown > 0 ? (
                                            <><Clock size={14} /> Resend in {resendCooldown}s</>
                                        ) : (
                                            <><Mail size={14} style={{ color: 'var(--info, #0284C7)' }} /> Send Verification</>
                                        )}
                                    </button>
                                )}
                                {profile.isEmailVerified === true && (
                                    <button
                                        type="button"
                                        className="ed-quick-action-btn"
                                        onClick={handleResendCredentials}
                                        disabled={credCooldown > 0 || sendingCredentials}
                                        title={credCooldown > 0 ? `Please wait ${credCooldown}s before resending login credentials` : 'Regenerate and email temporary login credentials (valid for 24 hours)'}
                                    >
                                        {sendingCredentials ? (
                                            <><Loader2 size={14} className="spin" /> Sending...</>
                                        ) : credCooldown > 0 ? (
                                            <><Clock size={14} /> Credentials in {credCooldown}s</>
                                        ) : (
                                            <><KeyRound size={14} style={{ color: 'var(--teal-dark, #007A72)' }} /> Resend Credentials</>
                                        )}
                                    </button>
                                )}
                                <button
                                    type="button"
                                    className="ed-quick-action-btn ed-quick-action-btn--warn"
                                    onClick={handleToggleStatus}
                                >
                                    {['Active', 'On Leave', 'Emergency Overriden'].includes(profile.accountStatus) ? (
                                        <><ToggleLeft size={15} /> Deactivate Account</>
                                    ) : (
                                        <><ToggleRight size={15} /> Activate Account</>
                                    )}
                                </button>
                                {profile.accountStatus === 'Deactivated' && profile.lockoutReason === 'FailedLoginAttempts' && (
                                    <div style={{ fontSize: '0.75rem', color: '#dc2626', fontWeight: 500, padding: '2px 4px' }}>
                                        Locked ({profile.failedLoginAttempts || 3} Failed Login Attempts) — click Activate Account to unlock.
                                    </div>
                                )}
                                <button
                                    type="button"
                                    className="ed-quick-action-btn ed-quick-action-btn--danger"
                                    onClick={handleArchive}
                                    disabled={deleting}
                                >
                                    {deleting ? <Loader2 size={14} className="spin" /> : <Archive size={14} />} Archive Employee
                                </button>
                            </div>
                        </div>
                    )}

                    <div className="ed-side-card">
                        <div className="ed-side-card-head">
                            <h4><Clock size={15} style={{ color: 'var(--info, #0284C7)' }} /> Recent Activity</h4>
                            <button type="button" className="ed-inline-edit-btn" onClick={() => setActiveSection('activity')}>
                                View All &rarr;
                            </button>
                        </div>
                        {loadingLogs ? (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                                {[1, 2, 3].map(i => (
                                    <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                        <Skeleton w="85%" />
                                        <Skeleton w="45%" />
                                    </div>
                                ))}
                            </div>
                        ) : activityLogs.length === 0 ? (
                            <div className="ed-empty" style={{ padding: '18px 0' }}>
                                <ClipboardList size={18} />
                                <p style={{ margin: 0, fontSize: 12 }}>No activity recorded</p>
                            </div>
                        ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                                {activityLogs.slice(0, 4).map(log => (
                                    <div key={log.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                                        <span style={{
                                            width: 7,
                                            height: 7,
                                            borderRadius: '50%',
                                            background: 'var(--info, #0284C7)',
                                            marginTop: 6,
                                            flexShrink: 0,
                                        }} />
                                        <div style={{ minWidth: 0, flex: 1 }}>
                                            <div style={{ fontSize: 12, fontWeight: 500, color: 'var(--tp, #0F172A)', lineHeight: 1.4 }}>
                                                {log.description}
                                            </div>
                                            <div style={{ fontSize: 11, color: 'var(--tt, #6B7280)', marginTop: 2 }}>
                                                {fmtDateTime(log.timestamp)}
                                            </div>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>

                    {/* Uploaded Documents moved to Right Column to balance layout */}
                    <div className="ed-side-card">
                        <div className="ed-side-card-head">
                            <h4><FileText size={15} style={{ color: 'var(--navy, #1A2238)' }} /> Uploaded Documents</h4>
                            <span className="ed-badge-count">{profile.attachments?.length ?? 0} files</span>
                        </div>
                        {!profile.attachments || profile.attachments.length === 0 ? (
                            <div className="ed-empty" style={{ padding: '14px 0' }}>
                                <FileText size={18} />
                                <p style={{ margin: 0, fontSize: 12 }}>No documents uploaded yet</p>
                            </div>
                        ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                {profile.attachments.map(att => {
                                    const sizeMB = (att.fileSize / (1024 * 1024)).toFixed(2);
                                    return (
                                        <div key={att.employeeAttachmentId} style={{ display: 'flex', alignItems: 'center', padding: '8px 10px', background: 'var(--s1, #F7F9FF)', borderRadius: 9, border: '1px solid var(--border, #E2E8F0)', justifyContent: 'space-between', gap: 8 }}>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                                                <div style={{ width: 28, height: 28, borderRadius: 7, background: 'var(--info-bg, rgba(2, 132, 199, 0.1))', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                                                    <FileText size={14} color="var(--info, #0284C7)" />
                                                </div>
                                                <div style={{ minWidth: 0 }}>
                                                    <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--tp, #0F172A)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={att.fileName}>
                                                        {att.fileName}
                                                    </div>
                                                    <div style={{ fontSize: 10.5, color: 'var(--tt, #6B7280)' }}>
                                                        {sizeMB} MB
                                                    </div>
                                                </div>
                                            </div>
                                            <a href={att.fileUrl} target="_blank" rel="noopener noreferrer" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: 26, height: 26, borderRadius: 6, border: '1px solid var(--border, #E2E8F0)', color: 'var(--ts, #374151)', background: 'var(--s0, #FFFFFF)', flexShrink: 0 }} title="Download / Open file">
                                                <Download size={12} />
                                            </a>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                </aside>
                )}
            </div>

            {showEdit && (
                <EditProfileModal
                    profile={profile}
                    rolesList={rolesList}
                    onClose={() => setShowEdit(false)}
                    onSaved={updated => {
                        setProfile(updated);
                        onEmployeeUpdated(updated);
                        setShowEdit(false);
                    }}
                />
            )}

            <ConfirmationModal
                isOpen={confirmModal.isOpen}
                variant={confirmModal.variant}
                title={confirmModal.title}
                description={confirmModal.description}
                confirmLabel={confirmModal.confirmLabel}
                cancelLabel={confirmModal.cancelLabel}
                isLoading={confirmModal.isLoading}
                extraContent={confirmModal.extraContent ?? (pendingAction ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                        {(pendingAction.type === 'archive' || (pendingAction.type === 'toggle' && pendingAction.nextStatus !== 'Active')) && (
                            <div style={{ padding: '10px 12px', background: 'rgba(220,38,38,0.06)', border: '1px solid rgba(220,38,38,0.2)', borderRadius: 8, fontSize: 12, color: 'var(--text-primary)', lineHeight: 1.5 }}>
                                <strong style={{ color: 'var(--status-failed)' }}>Warning:</strong> Historical tasks, comment logs, and recommendations will be archived in a read-only state.
                                <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, marginTop: 8, cursor: 'pointer', fontWeight: 500 }}>
                                    <input type="checkbox" checked={gateConsent} onChange={e => { setGateConsent(e.target.checked); gateConsentRef.current = e.target.checked; setGateError(''); }} style={{ marginTop: 2, accentColor: 'var(--status-failed)' }} />
                                    <span>I understand and agree to proceed with deactivation.</span>
                                </label>
                            </div>
                        )}
                        <div style={{ position: 'relative' }}>
                            <input id="gate-pw-input" type={showGatePassword ? 'text' : 'password'} placeholder="Enter your current password" style={{ width: '100%', paddingRight: 40, boxSizing: 'border-box', height: 38, borderRadius: 8, border: `1.5px solid ${gateError ? '#dc2626' : '#e2e8f0'}`, padding: '0 40px 0 12px', fontSize: 13, outline: 'none' }} autoFocus onChange={e => { setGatePassword(e.target.value); setGateError(''); }} onKeyDown={e => { if (e.key === 'Enter') document.getElementById('gate-confirm-btn')?.click(); }} />
                            <button type="button" onClick={() => setShowGatePassword(p => !p)} style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', color: '#94a3b8', display: 'flex' }} tabIndex={-1}>{showGatePassword ? <EyeOff size={15} /> : <Eye size={15} />}</button>
                        </div>
                        {gateError && <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#dc2626' }}><AlertCircle size={12} />{gateError}</div>}
                    </div>
                ) : undefined)}
                onConfirm={confirmModal.onConfirm}
                onCancel={() => setConfirmModal(CONFIRM_CLOSED)}
            />

            {/* [TEMPORARY - FOR TESTING ONLY - REMOVE BEFORE PRODUCTION] */}
            {showTempEmailModal && (
                <FormModal
                    isOpen={showTempEmailModal}
                    title="Change Email (Temporary Testing)"
                    onClose={() => !savingTempEmail && setShowTempEmailModal(false)}
                    onSubmit={handleTempChangeEmail}
                    submitLabel={savingTempEmail ? 'Updating...' : 'Update Email'}
                    isSubmitting={savingTempEmail}
                >
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                        <div style={{ padding: '8px 12px', background: 'rgba(245, 158, 11, 0.1)', border: '1px solid rgba(245, 158, 11, 0.35)', borderRadius: 8, fontSize: 12, color: '#92400E' }}>
                            <strong>Temporary Testing Feature:</strong> Swaps this verified account&apos;s email (fake emails like <code>test-archived-001@example.com</code> are accepted) while keeping its status <strong>Verified</strong>.
                        </div>
                        <div className="ed-field">
                            <label className="ed-label">Current Verified Email</label>
                            <input className="ed-input" type="text" value={profile.email || ''} disabled />
                        </div>
                        <div className="ed-field">
                            <label className="ed-label">New Email</label>
                            <input
                                className="ed-input"
                                type="email"
                                placeholder="e.g. test-archived-001@example.com"
                                value={tempNewEmail}
                                onChange={e => { setTempNewEmail(e.target.value); setTempEmailError(''); }}
                                autoFocus
                            />
                            {tempEmailError && <span style={{ fontSize: 12, color: '#dc2626', marginTop: 4 }}>{tempEmailError}</span>}
                        </div>
                    </div>
                </FormModal>
            )}
            {/* [/TEMPORARY] */}
        </div>
    );
}
