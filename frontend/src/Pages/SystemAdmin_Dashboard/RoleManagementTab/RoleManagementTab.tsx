import React, { useEffect, useState } from 'react';
import { filterHierarchyDepartments } from '../../../components/SystemAccessConfigCard/SystemAccessConfigCard';
import {
    Shield,
    Plus,
    Pencil,
    Trash2,
    Loader2,
    AlertCircle,
    Info,
    Settings,
    Key,
    Building2,
    Briefcase,
    ToggleLeft,
    ToggleRight,
    Users,
    CheckCircle2,
    XCircle,
    BarChart2,
    Clock,
    RefreshCw,
    TrendingUp,
    Activity,
    Lock,
    Calendar,
    Eye,
    Search,
    Award,
    ChevronRight,
    ChevronLeft,
    Layers,
    UserCheck,
} from 'lucide-react';
import { useToast } from '../../../components/Toast/Toast';
import api from '../../../api';
import StatusCard from '../../../components/StatusCard/StatusCard';
import DataTable, { ActionsDropdown } from '../../../components/ui/DataTable';
import SubTabNav from '../../../components/ui/SubTabNav';
import FormModal from '../../../components/FormModal/FormModal';
import ConfirmationModal from '../../../components/ConfirmationModal/ConfirmationModal';
import StatusBadge from '../../../components/ui/StatusBadge';
import SearchableSelect from '../../../components/ui/SearchableSelect';
import './RoleManagementTab.css';

// ─── Types ────────────────────────────────────────────────────────────────────

type SubTab = 'roles' | 'departments' | 'teams' | 'positions' | 'client-accounts' | 'overview';

// ── Client Accounts (FR-011) ──
export interface ClientAccountDTO {
    id: string;
    name: string;
    code: string;
    description: string;
    isActive: boolean;
    assignedCoordinators?: { userId: string; fullName: string }[];
    createdAt?: string;
}

export interface CreateClientAccountDTO {
    name: string;
    code: string;
    description?: string;
}

export interface UpdateClientAccountDTO {
    name?: string;
    code?: string;
    description?: string;
    isActive?: boolean;
}

export interface CoordinatorAssignmentDTO {
    coordinatorId: string;
    clientAccountIds: string[];
}

// ── Audit / Activity ──
export interface OrgAuditEntry {
    id: string;
    action: string;
    entityType: 'Department' | 'JobPosition' | 'Role';
    entityName: string;
    performedBy: string;
    performedAt: string;
    details?: string;
}

// ── Roles ──
export interface RoleResponseDTO {
    roleId: string;
    name: string;
    description?: string;
    isSystemDefined: boolean;
    permissions: string[];
}
export interface PermissionResponseDTO {
    permissionId: string;
    name: string;
    description?: string;
}
export interface CreateRoleDTO { name: string; description?: string; permissions: string[]; }
export interface UpdateRoleDTO { description?: string; permissions: string[]; }

// ── Departments ──
export interface DepartmentResponseDTO {
    departmentId: string;
    name: string;
    description?: string;
    code?: string;
    isActive?: boolean;
    status?: 'Active' | 'Inactive';
    employeeCount?: number;
    headEmployeeId?: string;
    headEmployeeName?: string;
    effectiveDate?: string;
    createdAt?: string;
}
export interface CreateDepartmentDTO {
    name: string;
    description?: string;
}

// ── Teams ──
export interface TeamMemberDTO {
    userId: string;
    fullName: string;
    employeeNumber?: string;
    role?: string;
    department?: string;
    availabilityStatus?: string;
    isAvailable?: boolean;
    isLeader?: boolean;
    joinedAt?: string;
}

export interface TeamResponseDTO {
    id: string;
    name: string;
    departmentId?: string;
    departmentName?: string;
    description?: string;
    teamLeaderId?: string;
    teamLeaderName?: string;
    isActive: boolean;
    memberCount: number;
    members: TeamMemberDTO[];
    createdAt?: string;
}

export interface DepartmentUserSummaryDTO {
    id: string;
    fullName: string;
    employeeNumber?: string;
    role?: string;
    jobPositionName?: string;
    departmentId?: string;
    departmentName?: string;
}

// ── Employees (for dropdowns) ──
export interface EmployeeSummaryDTO {
    employeeId: string;
    fullName: string;
    jobPositionName?: string;
}

// ── Job Positions ──
export type EmploymentType = 'Regular' | 'Probationary' | 'Contractual' | 'Project-Based';
export type PositionLevel = 'Entry Level' | 'Staff' | 'Supervisor' | 'Manager' | 'Executive';

export interface JobPositionResponseDTO {
    jobPositionId: string;
    name: string;
    description?: string;
    departmentId: string;
    departmentName: string;
    code?: string;
    isActive?: boolean;
    status?: 'Active' | 'Inactive';
    employeeCount?: number;
    reportsToId?: string;
    reportsToName?: string;
    employmentType?: EmploymentType;
    positionLevel?: PositionLevel;
    effectiveDate?: string;
    createdAt?: string;
}
export interface CreateJobPositionDTO {
    name: string;
    departmentId: string;
}

// ── Shared ──
interface ConfirmState {
    isOpen: boolean;
    variant: 'danger' | 'warning' | 'info' | 'success' | 'neutral';
    icon?: string;
    title: string;
    description: React.ReactNode;
    notice?: string;
    confirmLabel?: string;
    onConfirm: () => void;
}
const CONFIRM_CLOSED: ConfirmState = { isOpen: false, variant: 'neutral', title: '', description: '', onConfirm: () => { } };

// ─── Permission Helpers ───────────────────────────────────────────────────────

const CATEGORY_LABELS: Record<string, string> = {
    SystemAdmin: 'System Administration', Users: 'User Management',
    Roles: 'Role Management', Departments: 'Department Management',
    JobPositions: 'Job Position Management', Tasks: 'Task Management',
    Approvals: 'Approval Management', Recruitment: 'Recruitment Management',
    Dashboard: 'Dashboard', Reporting: 'Reporting',
};
function formatCategory(cat: string) { return CATEGORY_LABELS[cat] || cat.replace(/([A-Z])/g, ' $1').trim(); }
function groupPermissions(perms: PermissionResponseDTO[]): Record<string, PermissionResponseDTO[]> {
    const g: Record<string, PermissionResponseDTO[]> = {};
    perms.forEach(p => { const cat = p.name.split('.').length > 2 ? p.name.split('.')[1] : 'General'; if (!g[cat]) g[cat] = []; g[cat].push(p); });
    return g;
}
function getFriendlyName(name: string) { const p = name.split('.'); return p.length > 2 ? p.slice(2).join(' ').replace(/([A-Z])/g, ' $1').trim() : name; }
function togglePerm(set: Set<string>, name: string) { const n = new Set(set); n.has(name) ? n.delete(name) : n.add(name); return n; }
function toggleCat(set: Set<string>, perms: PermissionResponseDTO[], add: boolean) { const n = new Set(set); perms.forEach(p => (add ? n.add(p.name) : n.delete(p.name))); return n; }

// ─── SVG Donut Chart ─────────────────────────────────────────────────────────

const DONUT_COLORS = ['#00A99D', '#4318FF', '#FFB547', '#E31A1A', '#01B574', '#7551FF', '#3965FF', '#F59E0B'];

const DonutChart: React.FC<{ slices: { label: string; value: number }[]; total: number; colors?: string[]; size?: number }> = ({ slices, total, colors = DONUT_COLORS, size = 104 }) => {
    const r = 42; const circ = 2 * Math.PI * r;
    let offset = 0;
    const segments = slices.map((s, i) => {
        const pct = total > 0 ? s.value / total : 0;
        const dash = pct * circ;
        const seg = { color: colors[i % colors.length], dash, offset: -offset, pct };
        offset += dash;
        return seg;
    });
    return (
        <svg width={size} height={size} viewBox="0 0 110 110" style={{ flexShrink: 0 }}>
            <circle cx="55" cy="55" r={r} fill="none" stroke="#f1f5f9" strokeWidth="12" />
            {segments.map((seg, i) => seg.dash > 0 && (
                <circle key={i} cx="55" cy="55" r={r} fill="none"
                    stroke={seg.color} strokeWidth="12"
                    strokeDasharray={`${seg.dash} ${circ}`}
                    strokeDashoffset={seg.offset}
                    transform="rotate(-90 55 55)" />
            ))}
            <text x="55" y="52" textAnchor="middle" fontSize="18" fontWeight="800" fill="#1A2238">{total}</text>
            <text x="55" y="66" textAnchor="middle" fontSize="9" fill="#A3AED0">Total</text>
        </svg>
    );
};

// ─── Audit Entry Row ──────────────────────────────────────────────────────────

const AUDIT_ICON_MAP: Record<string, { icon: React.ReactNode; bg: string; color: string }> = {
    Created: { icon: <Plus size={11} />, bg: '#dcfce7', color: '#16a34a' },
    Updated: { icon: <Pencil size={11} />, bg: '#dbeafe', color: '#2563eb' },
    Deleted: { icon: <Trash2 size={11} />, bg: '#fee2e2', color: '#dc2626' },
    Activated: { icon: <CheckCircle2 size={11} />, bg: '#d1fae5', color: '#059669' },
    Deactivated: { icon: <XCircle size={11} />, bg: '#fef3c7', color: '#d97706' },
    Default: { icon: <Activity size={11} />, bg: '#ede9fe', color: '#7c3aed' },
};

function getAuditStyle(action: string) {
    const key = Object.keys(AUDIT_ICON_MAP).find(k => action.includes(k)) ?? 'Default';
    return AUDIT_ICON_MAP[key];
}

function formatRelativeTime(isoString: string): string {
    try {
        const diff = Math.floor((Date.now() - new Date(isoString).getTime()) / 1000);
        if (diff < 60) return `${diff}s ago`;
        if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
        if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
        return new Date(isoString).toLocaleDateString();
    } catch { return isoString; }
}

// ─── Sub-components ───────────────────────────────────────────────────────────

const RoleTypeBadge = ({ isSystem }: { isSystem: boolean }) => (
    <StatusBadge status={isSystem ? 'System' : 'Custom'} />
);

const ActiveStatusBadge = ({ isActive = true }: { isActive?: boolean }) => (
    <StatusBadge
        status={isActive ? 'Active' : 'Inactive'}
        icon={isActive ? <CheckCircle2 size={11} /> : <XCircle size={11} />}
    />
);

interface PermSelectorProps {
    grouped: Record<string, PermissionResponseDTO[]>;
    selected: Set<string>;
    setSelected: (s: Set<string>) => void;
    disabled?: boolean;
}
const PermissionSelector: React.FC<PermSelectorProps> = ({ grouped, selected, setSelected, disabled }) => {
    const [searchQuery, setSearchQuery] = useState('');

    const filtered = Object.entries(grouped).reduce((acc, [cat, perms]) => {
        const filteredPerms = searchQuery
            ? perms.filter(p =>
                p.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
                (p.description && p.description.toLowerCase().includes(searchQuery.toLowerCase())) ||
                getFriendlyName(p.name).toLowerCase().includes(searchQuery.toLowerCase())
            )
            : perms;
        if (filteredPerms.length > 0) acc[cat] = filteredPerms;
        return acc;
    }, {} as Record<string, PermissionResponseDTO[]>);

    return (
        <div className="rm2-perm-selector">
            <div className="rm2-perm-selector__header">
                <span className="rm2-form-label">Assign Permissions</span>
                <span className="rm2-perm-count">{selected.size} selected</span>
            </div>
            <div style={{ padding: '0 16px 8px' }}>
                <input type="text" className="report-input" placeholder="Search permissions..."
                    value={searchQuery}
                    onChange={e => setSearchQuery(e.target.value)}
                    style={{ width: '100%', fontSize: 13 }} />
            </div>
            <div className="rm2-perm-groups">
                {Object.entries(filtered).map(([cat, perms]) => {
                    const allSel = perms.every(p => selected.has(p.name));
                    const someSel = perms.some(p => selected.has(p.name)) && !allSel;
                    return (
                        <div key={cat} className="rm2-perm-group">
                            <label className="rm2-perm-category">
                                <input type="checkbox" checked={allSel} disabled={disabled}
                                    ref={el => { if (el) el.indeterminate = someSel; }}
                                    onChange={e => setSelected(toggleCat(selected, perms, e.target.checked))} />
                                <span>{formatCategory(cat)} <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>({perms.length})</span></span>
                            </label>
                            <div className="rm2-perm-items">
                                {perms.map(perm => (
                                    <label key={perm.permissionId} className="rm2-perm-item" title={perm.description}>
                                        <input type="checkbox" checked={selected.has(perm.name)} disabled={disabled}
                                            onChange={() => setSelected(togglePerm(selected, perm.name))} />
                                        <div className="rm2-perm-item__info">
                                            <span className="rm2-perm-item__name">{getFriendlyName(perm.name)}</span>
                                            {perm.description && <span className="rm2-perm-item__desc">{perm.description}</span>}
                                        </div>
                                    </label>
                                ))}
                            </div>
                        </div>
                    );
                })}
                {Object.keys(filtered).length === 0 && <p className="rm2-perm-empty">No permissions match your search.</p>}
            </div>
        </div>
    );
};

// ─── Constants ────────────────────────────────────────────────────────────────

const EMPLOYMENT_TYPES: EmploymentType[] = ['Regular', 'Probationary', 'Contractual', 'Project-Based'];
const POSITION_LEVELS: PositionLevel[] = ['Entry Level', 'Staff', 'Supervisor', 'Manager', 'Executive'];

// ─── Main Component ────────────────────────────────────────────────────────────

const PER_PAGE = 10;

// ─── Default form states ──────────────────────────────────────────────────────

const DEFAULT_DEPT_FORM = {
    name: '',
    description: '',
    code: '',
    status: 'Active' as const,
    headEmployeeId: '',
    effectiveDate: '',
};

const DEFAULT_POS_FORM = {
    name: '',
    departmentId: '',
    description: '',
    code: '',
    status: 'Active' as const,
    reportsToId: '',
    employmentType: 'Regular' as EmploymentType,
    positionLevel: 'Staff' as PositionLevel,
    effectiveDate: '',
};

const isLocalMockRolesEnabled = (): boolean =>
    Boolean(import.meta.env.DEV && import.meta.env.VITE_LOCAL_MOCK_ROLES === 'true');

const getLocalMockRoleData = () => {
    if (!isLocalMockRolesEnabled()) return null;
    const mods = (import.meta as any).glob('./roleManagementLocalMockData.ts', { eager: true }) as Record<string, any>;
    return mods['./roleManagementLocalMockData.ts'] ?? null;
};

const MasterPager: React.FC<{
    total: number;
    page: number;
    totalPages: number;
    label: string;
    onPageChange: (p: number) => void;
    perPage?: number;
}> = ({ total, page, totalPages, label, onPageChange, perPage = PER_PAGE }) => {
    const start = total === 0 ? 0 : (page - 1) * perPage + 1;
    const end = Math.min(page * perPage, total);
    return (
        <div className="rm2-master-footer">
            <span>Showing {start}–{end} of {total} {label}</span>
            <div className="rm2-pager">
                <button type="button" className="rm2-pager-btn" disabled={page <= 1} onClick={() => onPageChange(page - 1)} aria-label="Previous page">
                    <ChevronLeft size={12} />
                </button>
                <span className="rm2-pager-btn rm2-pager-btn--active">{page}</span>
                <button type="button" className="rm2-pager-btn" disabled={page >= totalPages} onClick={() => onPageChange(page + 1)} aria-label="Next page">
                    <ChevronRight size={12} />
                </button>
            </div>
        </div>
    );
};

export interface RoleManagementTabProps {
    initialSubTab?: SubTab;
    hideTeamsTab?: boolean;
    singleSection?: SubTab;
}

export default function RoleManagementTab({ initialSubTab, hideTeamsTab = false, singleSection }: RoleManagementTabProps = {}) {
    const { success: toastSuccess, error: toastError } = useToast();
    const [subTab, setSubTab] = useState<SubTab>(singleSection ?? initialSubTab ?? 'overview');

    useEffect(() => {
        if (singleSection) setSubTab(singleSection);
        else if (initialSubTab) setSubTab(initialSubTab);
    }, [singleSection, initialSubTab]);

    // ── Loading states ──
    const [rolesLoading, setRolesLoading] = useState(true);
    const [deptsLoading, setDeptsLoading] = useState(false);
    const [posLoading, setPosLoading] = useState(false);
    const [actionLoading, setActionLoading] = useState(false);
    const [employeesLoading, setEmployeesLoading] = useState(false);

    // ── Data ──
    const [roles, setRoles] = useState<RoleResponseDTO[]>([]);
    const [permissions, setPermissions] = useState<PermissionResponseDTO[]>([]);
    const [departments, setDepartments] = useState<DepartmentResponseDTO[]>([]);
    const [positions, setPositions] = useState<JobPositionResponseDTO[]>([]);
    const [employees, setEmployees] = useState<EmployeeSummaryDTO[]>([]);

    // ── Client Accounts (FR-011) ──
    const [clientAccounts, setClientAccounts] = useState<ClientAccountDTO[]>([]);
    const [caPage, setCaPage] = useState(1);
    const [coordinators, setCoordinators] = useState<EmployeeSummaryDTO[]>([]);
    const [caLoading, setCaLoading] = useState(false);
    const [caFormOpen, setCaFormOpen] = useState(false);
    const [editingCa, setEditingCa] = useState<ClientAccountDTO | null>(null);
    const [caForm, setCaForm] = useState({ name: '', code: '', description: '' });
    const [caErrors, setCaErrors] = useState<Record<string, string>>({});
    const [caActionLoading, setCaActionLoading] = useState(false);
    const [assignModalOpen, setAssignModalOpen] = useState(false);
    const [assignCoordinator, setAssignCoordinator] = useState('');
    const [assignCaIds, setAssignCaIds] = useState<Set<string>>(new Set());

    // ── Search / page / master-detail selection ──
    const [roleSearch, setRoleSearch] = useState(''); const [rolePage, setRolePage] = useState(1);
    const [roleFilter, setRoleFilter] = useState<'all' | 'system' | 'custom'>('all');
    const [selectedRoleId, setSelectedRoleId] = useState<string>('');
    const [roleDetailTab, setRoleDetailTab] = useState<'permissions' | 'users'>('permissions');

    const [deptSearch, setDeptSearch] = useState(''); const [deptPage, setDeptPage] = useState(1);
    const [deptFilter, setDeptFilter] = useState<'all' | 'active' | 'inactive'>('all');
    const [deptStaffFilter, setDeptStaffFilter] = useState<'all' | 'with-employees' | 'unassigned'>('all');
    const [deptHeadFilter, setDeptHeadFilter] = useState<'all' | 'has-head' | 'no-head'>('all');
    const [deptSort, setDeptSort] = useState<'name-asc' | 'name-desc' | 'employees-desc' | 'employees-asc'>('name-asc');
    const [selectedDeptId, setSelectedDeptId] = useState<string>('');
    const [deptDetailTab, setDeptDetailTab] = useState<'overview' | 'positions' | 'teams'>('overview');

    const [posSearch, setPosSearch] = useState(''); const [posPage, setPosPage] = useState(1);
    const [posFilter, setPosFilter] = useState<'all' | 'active' | 'inactive'>('active');
    const [selectedPosId, setSelectedPosId] = useState<string>('');
    const [posDetailTab, setPosDetailTab] = useState<'details' | 'hierarchy'>('details');

    const [selectedTeamId, setSelectedTeamId] = useState<string>('');

    const [caSearch, setCaSearch] = useState('');
    const [caFilter, setCaFilter] = useState<'all' | 'active' | 'inactive'>('all');
    const [selectedCaId, setSelectedCaId] = useState<string>('');
    const [distPage, setDistPage] = useState(1);

    // ── Teams ──
    const [teams, setTeams] = useState<TeamResponseDTO[]>([]);
    const [teamsLoading, setTeamsLoading] = useState(false);
    const [teamSearch, setTeamSearch] = useState('');
    const [teamDeptFilter, setTeamDeptFilter] = useState('');
    const [teamPage, setTeamPage] = useState(1);
    const [isCreateTeamOpen, setIsCreateTeamOpen] = useState(false);
    const [editingTeam, setEditingTeam] = useState<TeamResponseDTO | null>(null);
    const [viewingTeam, setViewingTeam] = useState<TeamResponseDTO | null>(null);
    const [teamForm, setTeamForm] = useState({
        name: '',
        departmentId: '',
        teamLeaderId: '',
        description: '',
        isActive: true,
        memberUserIds: [] as string[],
    });
    const [teamFormErrors, setTeamFormErrors] = useState<Record<string, string>>({});
    const [teamDirty, setTeamDirty] = useState(false);
    const [deptEmployees, setDeptEmployees] = useState<DepartmentUserSummaryDTO[]>([]);
    const [deptEmployeesLoading, setDeptEmployeesLoading] = useState(false);
    const [teamMemberSearch, setTeamMemberSearch] = useState('');

    // ── Modals ──
    const [confirmModal, setConfirmModal] = useState<ConfirmState>(CONFIRM_CLOSED);

    // Role form
    const [isCreateRoleOpen, setIsCreateRoleOpen] = useState(false);
    const [editingRole, setEditingRole] = useState<RoleResponseDTO | null>(null);
    const [createRoleName, setCreateRoleName] = useState('');
    const [createRoleDesc, setCreateRoleDesc] = useState('');
    const [createRolePerms, setCreateRolePerms] = useState<Set<string>>(new Set());
    const [createRoleErrors, setCreateRoleErrors] = useState<Record<string, string>>({});
    const [createRoleDirty, setCreateRoleDirty] = useState(false);
    const [editRoleDirty, setEditRoleDirty] = useState(false);
    const [editRoleDesc, setEditRoleDesc] = useState('');
    const [editRolePerms, setEditRolePerms] = useState<Set<string>>(new Set());
    const [editRoleError, setEditRoleError] = useState('');

    // Dept form
    const [isCreateDeptOpen, setIsCreateDeptOpen] = useState(false);
    const [editingDept, setEditingDept] = useState<DepartmentResponseDTO | null>(null);
    const [deptForm, setDeptForm] = useState(DEFAULT_DEPT_FORM);
    const [deptFormErrors, setDeptFormErrors] = useState<Record<string, string>>({});
    const [deptDirty, setDeptDirty] = useState(false);

    // Position form
    const [isCreatePosOpen, setIsCreatePosOpen] = useState(false);
    const [editingPos, setEditingPos] = useState<JobPositionResponseDTO | null>(null);
    const [posForm, setPosForm] = useState(DEFAULT_POS_FORM);
    const [posFormErrors, setPosFormErrors] = useState<Record<string, string>>({});
    const [posDirty, setPosDirty] = useState(false);

    // Quick-create dept from within position modal
    const [showQuickDept, setShowQuickDept] = useState(false);
    const [quickDeptForm, setQuickDeptForm] = useState({ name: '', code: '', effectiveDate: '' });
    const [quickDeptLoading, setQuickDeptLoading] = useState(false);
    const [quickDeptErrors, setQuickDeptErrors] = useState<Record<string, string>>({});

    // Audit / Activity Log
    const [auditEntries, setAuditEntries] = useState<OrgAuditEntry[]>([]);
    const [auditLoading, setAuditLoading] = useState(false);

    // ─────────────────────────── Fetch Functions ──────────────────────────────

    const fetchRoles = async () => {
        setRolesLoading(true);
        const mock = getLocalMockRoleData();
        try {
            const rRes = await api.get('/api/Role');
            const rd = rRes.data;

            const ROLE_MAP: Record<number, string> = { 0: 'Manager', 1: 'Coordinator', 2: 'Dispatcher', 3: 'Encoder', 4: 'Courier', 5: 'Accountant' };
            const normalize = (d: any): RoleResponseDTO => {
                const roleVal = d.role ?? d.Role;
                const roleInt = typeof roleVal === 'number' ? roleVal : parseInt(roleVal, 10);
                const roleName = ROLE_MAP[roleInt] || ((d.displayName ?? d.DisplayName) ?? String(roleVal));
                return {
                    roleId: String(roleVal),
                    name: roleName,
                    description: d.description ?? d.Description ?? '',
                    isSystemDefined: true,
                    permissions: d.permissions ?? d.Permissions ?? [],
                };
            };
            const rolesList: RoleResponseDTO[] = (Array.isArray(rd) ? rd : rd.data ?? rd.$values ?? []).map(normalize);
            if (rolesList.length === 0 && mock?.MOCK_ROLES) {
                setRoles(mock.MOCK_ROLES);
                setPermissions(mock.MOCK_PERMISSIONS ?? []);
            } else {
                setRoles(rolesList);
                const allPerms = new Set<string>();
                rolesList.forEach(r => r.permissions.forEach(p => allPerms.add(p)));
                if (allPerms.size === 0 && mock?.MOCK_PERMISSIONS) {
                    setPermissions(mock.MOCK_PERMISSIONS);
                } else {
                    setPermissions(Array.from(allPerms).map((p, i) => ({
                        permissionId: String(i),
                        name: p,
                        description: p,
                    })));
                }
            }
        } catch (e: any) {
            if (mock?.MOCK_ROLES) {
                setRoles(mock.MOCK_ROLES);
                setPermissions(mock.MOCK_PERMISSIONS ?? []);
            } else {
                toastError(e.message || 'Failed to load roles');
            }
        } finally { setRolesLoading(false); }
    };

    const fetchClientAccounts = async () => {
        setCaLoading(true);
        const mock = getLocalMockRoleData();
        try {
            const [caRes, coordRes] = await Promise.all([
                api.get('/api/client-accounts').catch(() => null),
                api.get('/api/user', { role: 1 }).catch(() => null),
            ]);
            let loadedCa: ClientAccountDTO[] = [];
            if (caRes) {
                const rd = caRes.data;
                loadedCa = Array.isArray(rd) ? rd : (rd.data?.items ?? (Array.isArray(rd.data) ? rd.data : rd.$values ?? []));
            }
            if (loadedCa.length === 0 && mock?.MOCK_CLIENT_ACCOUNTS) {
                setClientAccounts(mock.MOCK_CLIENT_ACCOUNTS);
            } else if (caRes) {
                setClientAccounts(loadedCa);
            }

            let loadedCoords: EmployeeSummaryDTO[] = [];
            if (coordRes) {
                const rd = coordRes.data;
                const raw = Array.isArray(rd) ? rd : (rd.data?.items ?? (Array.isArray(rd.data) ? rd.data : rd.$values ?? []));
                loadedCoords = raw.map((u: any) => ({
                    employeeId: u.id ?? u.userId ?? u.employeeId,
                    fullName: u.fullName ?? `${u.firstName ?? ''} ${u.lastName ?? ''}`.trim(),
                }));
            }
            if (loadedCoords.length === 0 && mock?.MOCK_COORDINATORS) {
                setCoordinators(mock.MOCK_COORDINATORS);
            } else if (coordRes) {
                setCoordinators(loadedCoords);
            }
        } catch {
            if (mock?.MOCK_CLIENT_ACCOUNTS) setClientAccounts(mock.MOCK_CLIENT_ACCOUNTS);
            if (mock?.MOCK_COORDINATORS) setCoordinators(mock.MOCK_COORDINATORS);
        }
        setCaLoading(false);
    };

    const fetchDepartments = async () => {
        setDeptsLoading(true);
        const mock = getLocalMockRoleData();
        try {
            // includeInactive: this management screen lists deactivated departments so they can be reactivated.
            const res = await api.get('/api/Department', { pageNumber: 1, pageSize: 100, includeInactive: true });
            const data = res.data;
            const normalize = (d: any): DepartmentResponseDTO => ({
                departmentId: d.departmentId ?? d.DepartmentId ?? d.id ?? d.Id,
                name: d.name ?? d.Name,
                description: d.description ?? d.Description,
                code: d.code ?? d.Code ?? '',
                isActive: d.isActive ?? d.IsActive ?? ((d.status ?? d.Status) === 'Active'),
                status: d.status ?? d.Status ?? (d.isActive ?? d.IsActive ? 'Active' : 'Inactive'),
                employeeCount: d.employeeCount ?? d.EmployeeCount ?? 0,
                headEmployeeId: d.headEmployeeId ?? d.HeadEmployeeId ?? '',
                headEmployeeName: d.headEmployeeName ?? d.HeadEmployeeName ?? '',
                effectiveDate: d.effectiveDate ?? d.EffectiveDate ?? '',
                createdAt: d.createdAt ?? d.CreatedAt,
            });
            const rawDepts = data?.data?.items ?? (Array.isArray(data?.data) ? data.data : []);
            if ((!Array.isArray(rawDepts) || rawDepts.length === 0) && mock?.MOCK_DEPARTMENTS) {
                setDepartments(mock.MOCK_DEPARTMENTS);
            } else {
                setDepartments(Array.isArray(rawDepts) ? rawDepts.map(normalize) : []);
            }
        } catch (e: any) {
            if (mock?.MOCK_DEPARTMENTS) {
                setDepartments(mock.MOCK_DEPARTMENTS);
            } else {
                toastError(e.message || 'Failed to load departments');
            }
        } finally { setDeptsLoading(false); }
    };

    const fetchPositions = async () => {
        setPosLoading(true);
        const mock = getLocalMockRoleData();
        try {
            const res = await api.get('/api/job-positions?pageNumber=1&pageSize=100&includeInactive=true');
            const data = res.data;
            const normalize = (p: any): JobPositionResponseDTO => ({
                jobPositionId: p.jobPositionId ?? p.JobPositionId ?? p.id ?? p.Id,
                name: p.name ?? p.Name,
                description: p.description ?? p.Description,
                departmentId: p.departmentId ?? p.DepartmentId,
                departmentName: p.departmentName ?? p.DepartmentName ?? '',
                code: p.code ?? p.Code ?? '',
                isActive: p.isActive ?? p.IsActive ?? ((p.status ?? p.Status) === 'Active'),
                status: p.status ?? p.Status ?? (p.isActive ?? p.IsActive ? 'Active' : 'Inactive'),
                employeeCount: p.employeeCount ?? p.EmployeeCount ?? 0,
                reportsToId: p.reportsToId ?? p.ReportsToId ?? '',
                reportsToName: p.reportsToName ?? p.ReportsToName ?? '',
                employmentType: p.employmentType ?? p.EmploymentType ?? 'Regular',
                positionLevel: p.positionLevel ?? p.PositionLevel ?? 'Staff',
                effectiveDate: p.effectiveDate ?? p.EffectiveDate ?? '',
                createdAt: p.createdAt ?? p.CreatedAt,
            });
            const rawPos = data?.data?.items ?? (Array.isArray(data?.data) ? data.data : []);
            setPositions(Array.isArray(rawPos) ? rawPos.map(normalize) : []);
        } catch (e: any) {
            if (mock?.MOCK_POSITIONS) {
                setPositions(mock.MOCK_POSITIONS);
            } else {
                toastError(e.message || 'Failed to load job positions');
            }
        } finally { setPosLoading(false); }
    };

    const fetchEmployees = async () => {
        if (employees.length > 0) return; // already loaded
        setEmployeesLoading(true);
        const mock = getLocalMockRoleData();
        try {
            const res = await api.get('/api/user');
            const data = res.data;
            const raw: any[] = Array.isArray(data) ? data : (data.data?.items ?? (Array.isArray(data.data) ? data.data : data.$values ?? []));
            if (raw.length === 0 && mock?.MOCK_EMPLOYEES) {
                setEmployees(mock.MOCK_EMPLOYEES);
            } else {
                setEmployees(raw.map((e: any): EmployeeSummaryDTO => ({
                    employeeId: e.employeeId ?? e.EmployeeId ?? e.id,
                    fullName: e.fullName ?? e.FullName ?? `${e.firstName ?? ''} ${e.lastName ?? ''}`.trim(),
                    jobPositionName: e.jobPositionName ?? e.JobPositionName ?? e.position,
                })));
            }
        } catch {
            setEmployees(mock?.MOCK_EMPLOYEES ?? []);
        } finally { setEmployeesLoading(false); }
    };

    const fetchAuditLog = async () => {
        setAuditLoading(true);
        const mock = getLocalMockRoleData();
        try {
            const res = await api.get('/api/audit-logs', { module: 'organization', limit: 20 });
            const data = res.data;
            const raw: any[] = Array.isArray(data) ? data : (data.data?.items ?? (Array.isArray(data.data) ? data.data : data.$values ?? []));
            if (raw.length === 0 && mock?.MOCK_AUDIT_ENTRIES) {
                setAuditEntries(mock.MOCK_AUDIT_ENTRIES);
            } else {
                setAuditEntries(raw.map((e: any): OrgAuditEntry => ({
                    id: e.id ?? e.activityLogId ?? e.ActivityLogId ?? String(Math.random()),
                    action: e.action ?? e.Action ?? e.description ?? e.Description ?? 'Activity',
                    entityType: e.entityType ?? e.EntityType ?? 'Department',
                    entityName: e.entityName ?? e.EntityName ?? e.targetName ?? '',
                    performedBy: e.performedBy ?? e.PerformedBy ?? e.actorName ?? e.ActorName ?? 'System',
                    performedAt: e.performedAt ?? e.PerformedAt ?? e.createdAt ?? e.CreatedAt ?? new Date().toISOString(),
                    details: e.details ?? e.Details,
                })));
            }
        } catch {
            setAuditEntries(mock?.MOCK_AUDIT_ENTRIES ?? []);
        } finally { setAuditLoading(false); }
    };

    const fetchTeams = async (deptId?: string) => {
        setTeamsLoading(true);
        const mock = getLocalMockRoleData();
        try {
            const params: any = { pageNumber: 1, pageSize: 200, includeInactive: true };
            if (deptId) params.departmentId = deptId;
            const res = await api.get('/api/Team', params);
            const rd = res.data;
            const raw = rd?.data?.items ?? (Array.isArray(rd?.data) ? rd.data : (Array.isArray(rd) ? rd : rd?.$values ?? []));
            if ((!Array.isArray(raw) || raw.length === 0) && mock?.MOCK_TEAMS) {
                const list: TeamResponseDTO[] = mock.MOCK_TEAMS;
                setTeams(deptId ? list.filter(t => t.departmentId === deptId) : list);
            } else {
                setTeams(raw.map((t: any): TeamResponseDTO => ({
                    id: t.id ?? t.Id,
                    name: t.name ?? t.Name,
                    departmentId: t.departmentId ?? t.DepartmentId,
                    departmentName: t.departmentName ?? t.DepartmentName ?? '',
                    description: t.description ?? t.Description ?? '',
                    teamLeaderId: t.teamLeaderId ?? t.TeamLeaderId,
                    teamLeaderName: t.teamLeaderName ?? t.TeamLeaderName,
                    isActive: t.isActive ?? t.IsActive ?? true,
                    memberCount: t.memberCount ?? t.MemberCount ?? (t.members?.length ?? 0),
                    members: (t.members ?? t.Members ?? []).map((m: any): TeamMemberDTO => ({
                        userId: m.userId ?? m.UserId ?? m.id,
                        fullName: m.fullName ?? m.FullName ?? '',
                        employeeNumber: m.employeeNumber ?? m.EmployeeNumber ?? '',
                        role: m.role ?? m.Role ?? '',
                        department: m.department ?? m.Department ?? '',
                        availabilityStatus: m.availabilityStatus ?? m.AvailabilityStatus,
                        isAvailable: m.isAvailable ?? m.IsAvailable ?? true,
                        isLeader: m.isLeader ?? m.IsLeader ?? (t.teamLeaderId ? (m.userId ?? m.UserId ?? m.id) === t.teamLeaderId : false),
                        joinedAt: m.joinedAt ?? m.JoinedAt,
                    })),
                    createdAt: t.createdAt ?? t.CreatedAt,
                })));
            }
        } catch (e: any) {
            if (mock?.MOCK_TEAMS) {
                const list: TeamResponseDTO[] = mock.MOCK_TEAMS;
                setTeams(deptId ? list.filter(t => t.departmentId === deptId) : list);
            } else {
                toastError(e.message || 'Failed to load teams');
            }
        } finally {
            setTeamsLoading(false);
        }
    };

    const fetchDeptEmployees = async (deptId: string) => {
        if (!deptId) {
            setDeptEmployees([]);
            return;
        }
        setDeptEmployeesLoading(true);
        const mock = getLocalMockRoleData();
        try {
            // Priority 1: dedicated department roster endpoint
            try {
                const rosterRes = await api.get(`/api/Department/roster/${deptId}`);
                const rData = rosterRes?.data?.data;
                if (rosterRes?.data?.isSuccess && Array.isArray(rData?.members) && rData.members.length > 0) {
                    setDeptEmployees(rData.members.map((u: any): DepartmentUserSummaryDTO => {
                        const rawPos = (u.jobPositionName ?? u.position ?? '').trim();
                        const cleanPos = rawPos && rawPos !== '—' && rawPos !== '-' ? rawPos : undefined;
                        return {
                            id: String(u.id ?? u.userId),
                            fullName: (u.fullName ?? `${u.firstName ?? ''} ${u.lastName ?? ''}`).trim(),
                            employeeNumber: u.employeeNumber ?? u.EmployeeNumber ?? '',
                            role: u.role ?? u.roleName ?? (typeof u.role === 'string' ? u.role : ''),
                            jobPositionName: cleanPos,
                            departmentId: deptId,
                            departmentName: rData.departmentName,
                        };
                    }));
                    return;
                }
            } catch {
                // Fall back to /api/user query
            }

            // Priority 2: query users filtered by departmentId
            const res = await api.get('/api/user', {
                departmentId: deptId,
                pageSize: 100,
                status: 'Active',
            });
            const rd = res.data;
            const raw = rd?.data?.items ?? (Array.isArray(rd?.data) ? rd.data : (Array.isArray(rd) ? rd : rd?.$values ?? []));
            if ((!Array.isArray(raw) || raw.length === 0) && mock?.MOCK_DEPT_EMPLOYEES) {
                setDeptEmployees(mock.MOCK_DEPT_EMPLOYEES.filter((u: DepartmentUserSummaryDTO) => u.departmentId === deptId));
            } else {
                setDeptEmployees(raw.map((u: any): DepartmentUserSummaryDTO => ({
                    id: String(u.id ?? u.userId ?? u.employeeId),
                    fullName: (u.fullName ?? `${u.firstName ?? ''} ${u.lastName ?? ''}`).trim(),
                    employeeNumber: u.employeeNumber ?? u.EmployeeNumber ?? '',
                    role: u.roleName ?? (typeof u.role === 'string' ? u.role : ''),
                    jobPositionName: u.jobPositionName ?? u.position,
                    departmentId: u.departmentId,
                    departmentName: u.departmentName,
                })));
            }
        } catch {
            if (mock?.MOCK_DEPT_EMPLOYEES) {
                setDeptEmployees(mock.MOCK_DEPT_EMPLOYEES.filter((u: DepartmentUserSummaryDTO) => u.departmentId === deptId));
            } else {
                setDeptEmployees([]);
            }
        } finally {
            setDeptEmployeesLoading(false);
        }
    };

    useEffect(() => { fetchRoles(); fetchEmployees(); }, []);
    useEffect(() => {
        if (subTab === 'departments') {
            if (departments.length === 0) fetchDepartments();
            if (positions.length === 0) fetchPositions();
            if (teams.length === 0) fetchTeams();
            fetchEmployees();
        }
    }, [subTab]);
    useEffect(() => {
        if (subTab === 'teams') {
            if (departments.length === 0) fetchDepartments();
            fetchTeams(teamDeptFilter || undefined);
        }
    }, [subTab, teamDeptFilter]);
    useEffect(() => {
        if (subTab === 'positions') {
            if (positions.length === 0) fetchPositions();
            if (departments.length === 0) fetchDepartments();
        }
    }, [subTab]);
    useEffect(() => {
        if (subTab === 'client-accounts') { fetchClientAccounts(); }
        if (subTab === 'overview') {
            if (departments.length === 0) fetchDepartments();
            if (positions.length === 0) fetchPositions();
            fetchAuditLog();
        }
    }, [subTab]);

    // Fetch employees when dept/pos modals open
    useEffect(() => { if (isCreateDeptOpen || !!editingDept) fetchEmployees(); }, [isCreateDeptOpen, editingDept]);

    // ─── Derived Data ─────────────────────────────────────────────────────────

    const grouped = groupPermissions(permissions);

    const filteredRoles = roles.filter(r => {
        const matchesSearch = r.name.toLowerCase().includes(roleSearch.toLowerCase()) ||
            (r.description || '').toLowerCase().includes(roleSearch.toLowerCase());
        const matchesType = roleFilter === 'all' || (roleFilter === 'system' ? r.isSystemDefined : !r.isSystemDefined);
        return matchesSearch && matchesType;
    });
    const roleTotalPages = Math.max(1, Math.ceil(filteredRoles.length / PER_PAGE));
    const pagedRoles = filteredRoles.slice((rolePage - 1) * PER_PAGE, rolePage * PER_PAGE);
    const selectedRole = filteredRoles.find(r => r.roleId === selectedRoleId) ?? filteredRoles[0] ?? null;

    const filteredDepts = departments
        .filter(d => {
            const q = deptSearch.toLowerCase();
            const matchesSearch = d.name.toLowerCase().includes(q) ||
                (d.code || '').toLowerCase().includes(q) ||
                (d.description || '').toLowerCase().includes(q) ||
                (d.headEmployeeName || '').toLowerCase().includes(q);
            const isActive = d.status === 'Active' || d.isActive !== false;
            const matchesStatus = deptFilter === 'all' || (deptFilter === 'active' ? isActive : !isActive);
            const empCount = d.employeeCount ?? 0;
            const matchesStaff = deptStaffFilter === 'all' ||
                (deptStaffFilter === 'with-employees' ? empCount > 0 : empCount === 0);
            const hasHead = Boolean(d.headEmployeeId || d.headEmployeeName);
            const matchesHead = deptHeadFilter === 'all' ||
                (deptHeadFilter === 'has-head' ? hasHead : !hasHead);
            return matchesSearch && matchesStatus && matchesStaff && matchesHead;
        })
        .sort((a, b) => {
            if (deptSort === 'name-desc') return b.name.localeCompare(a.name);
            if (deptSort === 'employees-desc') return (b.employeeCount ?? 0) - (a.employeeCount ?? 0) || a.name.localeCompare(b.name);
            if (deptSort === 'employees-asc') return (a.employeeCount ?? 0) - (b.employeeCount ?? 0) || a.name.localeCompare(b.name);
            return a.name.localeCompare(b.name);
        });
    const deptTotalPages = Math.max(1, Math.ceil(filteredDepts.length / PER_PAGE));
    const pagedDepts = filteredDepts.slice((deptPage - 1) * PER_PAGE, deptPage * PER_PAGE);
    const selectedDept = filteredDepts.find(d => d.departmentId === selectedDeptId) ?? filteredDepts[0] ?? null;

    const filteredTeams = teams.filter(t => {
        const matchesSearch =
            t.name.toLowerCase().includes(teamSearch.toLowerCase()) ||
            (t.description || '').toLowerCase().includes(teamSearch.toLowerCase()) ||
            (t.departmentName || '').toLowerCase().includes(teamSearch.toLowerCase());
        const matchesDept = !teamDeptFilter || t.departmentId === teamDeptFilter;
        return matchesSearch && matchesDept;
    });
    const teamTotalPages = Math.max(1, Math.ceil(filteredTeams.length / PER_PAGE));
    const pagedTeams = filteredTeams.slice((teamPage - 1) * PER_PAGE, teamPage * PER_PAGE);
    const selectedTeam = filteredTeams.find(t => t.id === selectedTeamId) ?? filteredTeams[0] ?? null;

    const filteredPos = positions.filter(p => {
        const matchesSearch = p.name.toLowerCase().includes(posSearch.toLowerCase()) ||
            (p.code || '').toLowerCase().includes(posSearch.toLowerCase()) ||
            p.departmentName.toLowerCase().includes(posSearch.toLowerCase());
        const isActive = p.status === 'Active' || p.isActive !== false;
        const matchesStatus = posFilter === 'all' || (posFilter === 'active' ? isActive : !isActive);
        return matchesSearch && matchesStatus;
    });
    const posTotalPages = Math.max(1, Math.ceil(filteredPos.length / PER_PAGE));
    const pagedPos = filteredPos.slice((posPage - 1) * PER_PAGE, posPage * PER_PAGE);
    const selectedPos = filteredPos.find(p => p.jobPositionId === selectedPosId) ?? filteredPos[0] ?? null;

    const filteredClientAccounts = clientAccounts.filter(ca => {
        const matchesSearch = ca.name.toLowerCase().includes(caSearch.toLowerCase()) ||
            (ca.code || '').toLowerCase().includes(caSearch.toLowerCase()) ||
            (ca.description || '').toLowerCase().includes(caSearch.toLowerCase());
        const matchesStatus = caFilter === 'all' || (caFilter === 'active' ? ca.isActive : !ca.isActive);
        return matchesSearch && matchesStatus;
    });
    const caTotalPages = Math.max(1, Math.ceil(filteredClientAccounts.length / PER_PAGE));
    const pagedClientAccounts = filteredClientAccounts.slice((caPage - 1) * PER_PAGE, caPage * PER_PAGE);
    const selectedCa = filteredClientAccounts.find(ca => ca.id === selectedCaId) ?? filteredClientAccounts[0] ?? null;

    // ─── Role Actions ─────────────────────────────────────────────────────────

    const openCreatePos = () => {
        setPosForm(DEFAULT_POS_FORM); setPosFormErrors({});
        setShowQuickDept(false); setQuickDeptForm({ name: '', code: '', effectiveDate: '' }); setQuickDeptErrors({});
        setIsCreatePosOpen(true);
    };

    const handleQuickCreateDept = async () => {
        const errors: Record<string, string> = {};
        if (!quickDeptForm.name.trim()) errors.name = 'Name is required.';
        if (!quickDeptForm.code.trim()) errors.code = 'Code is required.';
        else if (!/^[a-zA-Z0-9]+$/.test(quickDeptForm.code.trim())) errors.code = 'Alphanumeric only.';
        if (!quickDeptForm.effectiveDate) errors.effectiveDate = 'Effective date is required.';
        if (Object.keys(errors).length) { setQuickDeptErrors(errors); return; }
        setQuickDeptLoading(true);
        try {
            const res = await api.post('/api/Department', {
                name: quickDeptForm.name.trim(),
                code: quickDeptForm.code.trim().toUpperCase(),
                status: 'Active',
                effectiveDate: quickDeptForm.effectiveDate,
            });
            const created = res.data;
            toastSuccess(`Department "${created.name ?? quickDeptForm.name}" created!`);
            await fetchDepartments();
            const newId = created.departmentId ?? created.DepartmentId ?? '';
            if (newId) setPosForm(f => ({ ...f, departmentId: newId }));
            setShowQuickDept(false);
            setQuickDeptForm({ name: '', code: '', effectiveDate: '' }); setQuickDeptErrors({});
        } catch (e: any) { toastError(e.response?.data?.message || e.message || 'Failed to create department.'); setQuickDeptErrors({ api: e.response?.data?.message || e.message }); } finally { setQuickDeptLoading(false); }
    };

    const openViewRole = (role: RoleResponseDTO) => {
        setEditingRole(role);
    };

    const closeViewRole = () => {
        setEditingRole(null);
    };

    // ─── Department Actions ───────────────────────────────────────────────────

    const openCreateDept = () => {
        setDeptForm(DEFAULT_DEPT_FORM);
        setDeptFormErrors({});
        setIsCreateDeptOpen(true);
    };

    const validateDeptForm = () => {
        const errors: Record<string, string> = {};

        // Name: required, unique, letters/numbers/spaces, max 100
        if (!deptForm.name.trim()) {
            errors.name = 'Department name is required.';
        } else if (deptForm.name.trim().length < 2) {
            errors.name = 'Name must be at least 2 characters.';
        } else if (deptForm.name.trim().length > 100) {
            errors.name = 'Name must not exceed 100 characters.';
        } else if (!/^[a-zA-Z0-9 ]+$/.test(deptForm.name.trim())) {
            errors.name = 'Name may only contain letters, numbers, and spaces.';
        } else {
            // Only active departments reserve a name (matches the API); a deactivated one can be recreated.
            const existing = departments.find(d =>
                (d.status === 'Active' || d.isActive !== false) &&
                d.name.toLowerCase() === deptForm.name.trim().toLowerCase() &&
                d.departmentId !== (editingDept?.departmentId ?? ''));
            if (existing) errors.name = 'A department with this name already exists.';
        }

        // Code: required, unique, alphanumeric, max 20
        if (!deptForm.code.trim()) {
            errors.code = 'Department code is required.';
        } else if (!/^[a-zA-Z0-9]+$/.test(deptForm.code.trim())) {
            errors.code = 'Code must be alphanumeric (no spaces or special characters).';
        } else if (deptForm.code.trim().length > 20) {
            errors.code = 'Code must not exceed 20 characters.';
        } else {
            const codeExists = departments.find(d =>
                (d.code || '').toLowerCase() === deptForm.code.trim().toLowerCase() &&
                d.departmentId !== (editingDept?.departmentId ?? ''));
            if (codeExists) errors.code = 'This department code is already in use.';
        }

        // Description: optional, max 500
        if (deptForm.description.length > 500) {
            errors.description = 'Description must not exceed 500 characters.';
        }

        // Effective Date: required
        if (!deptForm.effectiveDate) {
            errors.effectiveDate = 'Effective date is required.';
        }

        return errors;
    };

    const handleCreateDept = async (e: React.FormEvent) => {
        e.preventDefault();
        const errors = validateDeptForm();
        if (Object.keys(errors).length) { setDeptFormErrors(errors); return; }
        setActionLoading(true);
        try {
            const res = await api.post('/api/Department', { name: deptForm.name.trim(), description: deptForm.description.trim() || undefined });
            toastSuccess('Department created successfully!');
            setDeptDirty(false); setIsCreateDeptOpen(false); fetchDepartments();
        } catch (e: any) { toastError(e.response?.data?.message || e.message || 'Failed to create department.'); setDeptFormErrors({ api: e.response?.data?.message || e.message }); } finally { setActionLoading(false); }
    };

    const openEditDept = (dept: DepartmentResponseDTO) => {
        setEditingDept(dept);
        setDeptForm({
            name: dept.name,
            description: dept.description || '',
            code: dept.code || '',
            status: dept.status ?? (dept.isActive !== false ? 'Active' : 'Inactive'),
            headEmployeeId: dept.headEmployeeId || '',
            effectiveDate: dept.effectiveDate ? dept.effectiveDate.split('T')[0] : '',
        });
        setDeptFormErrors({});
    };

    const handleEditDept = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!editingDept) return;
        const errors = validateDeptForm();
        if (Object.keys(errors).length) { setDeptFormErrors(errors); return; }
        setActionLoading(true);
        try {
            const res = await api.put(`/api/Department/${editingDept.departmentId}`, { name: deptForm.name.trim(), description: deptForm.description.trim() || undefined });
            toastSuccess('Department updated successfully!');
            setEditingDept(null); fetchDepartments();
        } catch (e: any) { toastError(e.response?.data?.message || e.message || 'Failed to update department.'); setDeptFormErrors({ api: e.response?.data?.message || e.message }); } finally { setActionLoading(false); }
    };

    const confirmToggleDeptStatus = (dept: DepartmentResponseDTO) => {
        const currentlyActive = dept.status === 'Active' || dept.isActive !== false;
        const activate = !currentlyActive;
        setConfirmModal({
            isOpen: true, variant: activate ? 'success' : 'warning',
            icon: activate ? 'ti-check' : 'ti-alert-triangle',
            title: `${activate ? 'Activate' : 'Deactivate'} Department?`,
            description: (<>Are you sure you want to <strong>{activate ? 'activate' : 'deactivate'}</strong> the department <strong>{dept.name}</strong>?</>),
            notice: !activate ? 'Deactivated departments will not be available for new employee assignments.' : undefined,
            confirmLabel: activate ? 'Activate' : 'Deactivate',
            onConfirm: async () => {
                setActionLoading(true);
                try {
                    if (activate) {
                        await api.patch(`/api/Department/${dept.departmentId}/activate`);
                        toastSuccess('Department activated.');
                    } else {
                        await api.delete(`/api/Department/${dept.departmentId}`);
                        toastSuccess(`Department deactivated.`);
                    }
                    setConfirmModal(CONFIRM_CLOSED); fetchDepartments();
                } catch (e: any) { toastError(e.response?.data?.message || e.message || (activate ? 'Failed to activate.' : 'Failed to deactivate.')); setConfirmModal(CONFIRM_CLOSED); } finally { setActionLoading(false); }
            },
        });
    };

    const confirmDeleteDept = (dept: DepartmentResponseDTO) => {
        const empCount = dept.employeeCount ?? 0;
        setConfirmModal({
            isOpen: true, variant: 'danger', icon: 'ti-trash',
            title: `Delete Department: ${dept.name}?`,
            description: (<>Permanently delete department <strong>{dept.name}</strong>? This cannot be undone.</>),
            notice: empCount > 0
                ? `This department has ${empCount} active employee(s). Reassign them before deleting.`
                : 'All associated job positions will also be removed.',
            confirmLabel: empCount > 0 ? undefined : 'Delete Department',
            onConfirm: empCount > 0 ? () => setConfirmModal(CONFIRM_CLOSED) : async () => {
                setActionLoading(true);
                try {
                    const res = await api.delete(`/api/Department/${dept.departmentId}`);
                    toastSuccess('Department deleted.'); setConfirmModal(CONFIRM_CLOSED); fetchDepartments();
                } catch (e: any) { toastError(e.response?.data?.message || e.message || 'Failed to delete department.'); setConfirmModal(CONFIRM_CLOSED); } finally { setActionLoading(false); }
            },
        });
    };

    // ─── Position Actions ─────────────────────────────────────────────────────

    const validatePosForm = () => {
        const errors: Record<string, string> = {};

        // Position Title: required, unique within dept, max 100
        if (!posForm.name.trim()) {
            errors.name = 'Position title is required.';
        } else if (posForm.name.trim().length > 100) {
            errors.name = 'Title must not exceed 100 characters.';
        } else {
            // Only active positions reserve a name within a department (matches the API).
            const existing = positions.find(p =>
                (p.status === 'Active' || p.isActive !== false) &&
                p.name.toLowerCase() === posForm.name.trim().toLowerCase() &&
                p.departmentId === posForm.departmentId &&
                p.jobPositionId !== (editingPos?.jobPositionId ?? ''));
            if (existing) errors.name = 'A position with this title already exists in this department.';
        }

        // Code: required, unique, max 20
        if (!posForm.code.trim()) {
            errors.code = 'Position code is required.';
        } else if (posForm.code.trim().length > 20) {
            errors.code = 'Code must not exceed 20 characters.';
        } else {
            const codeExists = positions.find(p =>
                (p.code || '').toLowerCase() === posForm.code.trim().toLowerCase() &&
                p.jobPositionId !== (editingPos?.jobPositionId ?? ''));
            if (codeExists) errors.code = 'This position code is already in use.';
        }

        // Department: required
        if (!posForm.departmentId) errors.departmentId = 'Department is required.';

        // Description: optional, max 1000
        if (posForm.description.length > 1000) {
            errors.description = 'Description must not exceed 1,000 characters.';
        }

        // Effective Date: required
        if (!posForm.effectiveDate) {
            errors.effectiveDate = 'Effective date is required.';
        }

        return errors;
    };

    const handleCreatePos = async (e: React.FormEvent) => {
        e.preventDefault();
        const errors = validatePosForm();
        if (Object.keys(errors).length) { setPosFormErrors(errors); return; }
        setActionLoading(true);
        try {
            const res = await api.post('/api/job-positions', { name: posForm.name.trim(), departmentId: posForm.departmentId });
            toastSuccess('Position created successfully!');
            setIsCreatePosOpen(false); fetchPositions();
        } catch (e: any) { toastError(e.response?.data?.message || e.message || 'Failed to create position.'); setPosFormErrors({ api: e.response?.data?.message || e.message }); } finally { setActionLoading(false); }
    };

    const openEditPos = (pos: JobPositionResponseDTO) => {
        setEditingPos(pos);
        setPosForm({
            name: pos.name,
            description: pos.description || '',
            code: pos.code || '',
            departmentId: pos.departmentId,
            status: pos.status ?? (pos.isActive !== false ? 'Active' : 'Inactive'),
            reportsToId: pos.reportsToId || '',
            employmentType: pos.employmentType ?? 'Regular',
            positionLevel: pos.positionLevel ?? 'Staff',
            effectiveDate: pos.effectiveDate ? pos.effectiveDate.split('T')[0] : '',
        });
        setPosFormErrors({});
    };

    const handleEditPos = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!editingPos) return;
        const errors = validatePosForm();
        if (Object.keys(errors).length) { setPosFormErrors(errors); return; }
        setActionLoading(true);
        try {
            const res = await api.put(`/api/job-positions/${editingPos.jobPositionId}`, { name: posForm.name.trim(), departmentId: posForm.departmentId });
            toastSuccess('Position updated successfully!');
            setEditingPos(null); fetchPositions();
        } catch (e: any) { toastError(e.response?.data?.message || e.message || 'Failed to update position.'); setPosFormErrors({ api: e.response?.data?.message || e.message }); } finally { setActionLoading(false); }
    };

    const confirmTogglePosStatus = (pos: JobPositionResponseDTO) => {
        const currentlyActive = pos.status === 'Active' || pos.isActive !== false;
        const activate = !currentlyActive;
        setConfirmModal({
            isOpen: true, variant: activate ? 'success' : 'warning',
            icon: activate ? 'ti-check' : 'ti-alert-triangle',
            title: `${activate ? 'Activate' : 'Deactivate'} Position?`,
            description: (<>Are you sure you want to <strong>{activate ? 'activate' : 'deactivate'}</strong> the position <strong>{pos.name}</strong>?</>),
            notice: !activate ? 'Deactivated positions will not be available for new employee assignments.' : undefined,
            confirmLabel: activate ? 'Activate' : 'Deactivate',
            onConfirm: async () => {
                setActionLoading(true);
                try {
                    if (activate) {
                        await api.patch(`/api/job-positions/${pos.jobPositionId}/activate`);
                        toastSuccess('Position activated.');
                    } else {
                        await api.delete(`/api/job-positions/${pos.jobPositionId}`);
                        toastSuccess(`Position deactivated.`);
                    }
                    // The position moves to the other status filter, so drop the stale selection.
                    if (selectedPosId === pos.jobPositionId) setSelectedPosId('');
                    setConfirmModal(CONFIRM_CLOSED);
                    await fetchPositions();
                } catch (e: any) { toastError(e.response?.data?.message || e.message || (activate ? 'Failed to activate.' : 'Failed to deactivate.')); setConfirmModal(CONFIRM_CLOSED); } finally { setActionLoading(false); }
            },
        });
    };

    const confirmDeletePos = (pos: JobPositionResponseDTO) => {
        const empCount = pos.employeeCount ?? 0;
        setConfirmModal({
            isOpen: true, variant: 'danger', icon: 'ti-trash',
            title: `Delete Position: ${pos.name}?`,
            description: (<>Permanently delete position <strong>{pos.name}</strong>? This cannot be undone.</>),
            notice: empCount > 0
                ? `This position has ${empCount} active employee(s). Reassign them before deleting.`
                : undefined,
            confirmLabel: empCount > 0 ? undefined : 'Delete Position',
            onConfirm: empCount > 0 ? () => setConfirmModal(CONFIRM_CLOSED) : async () => {
                setActionLoading(true);
                try {
                    await api.delete(`/api/job-positions/${pos.jobPositionId}`);
                    setPositions(prev => prev.filter(p => p.jobPositionId !== pos.jobPositionId));
                    if (selectedPosId === pos.jobPositionId) setSelectedPosId('');
                    toastSuccess('Position deleted.');
                    setConfirmModal(CONFIRM_CLOSED);
                    await fetchPositions();
                } catch (e: any) { toastError(e.response?.data?.message || e.message || 'Failed to delete position.'); setConfirmModal(CONFIRM_CLOSED); } finally { setActionLoading(false); }
            },
        });
    };

    // ─── Team Actions ─────────────────────────────────────────────────────────

    const openCreateTeam = () => {
        if (teams.length === 0) fetchTeams();
        if (departments.length === 0) fetchDepartments();
        setEditingTeam(null);
        const initialDept = teamDeptFilter || '';
        setTeamForm({
            name: '',
            departmentId: initialDept,
            teamLeaderId: '',
            description: '',
            isActive: true,
            memberUserIds: [],
        });
        setTeamFormErrors({});
        setTeamMemberSearch('');
        if (initialDept) {
            fetchDeptEmployees(initialDept);
        } else {
            setDeptEmployees([]);
        }
        setIsCreateTeamOpen(true);
    };

    const openCreateTeamForDept = (dept: DepartmentResponseDTO) => {
        if (teams.length === 0) fetchTeams();
        setEditingTeam(null);
        setTeamForm({
            name: '',
            departmentId: dept.departmentId,
            teamLeaderId: '',
            description: '',
            isActive: true,
            memberUserIds: [],
        });
        setTeamFormErrors({});
        setTeamMemberSearch('');
        fetchDeptEmployees(dept.departmentId);
        setIsCreateTeamOpen(true);
    };

    const openEditTeam = (team: TeamResponseDTO) => {
        if (teams.length === 0) fetchTeams();
        if (departments.length === 0) fetchDepartments();
        setEditingTeam(team);
        const deptId = team.departmentId || '';
        setTeamForm({
            name: team.name,
            departmentId: deptId,
            teamLeaderId: team.teamLeaderId || '',
            description: team.description || '',
            isActive: team.isActive,
            memberUserIds: (team.members || []).map(m => m.userId),
        });
        setTeamFormErrors({});
        setTeamMemberSearch('');
        if (deptId) {
            fetchDeptEmployees(deptId);
        } else {
            setDeptEmployees([]);
        }
        setIsCreateTeamOpen(true);
    };

    const handleTeamDeptChange = (newDeptId: string) => {
        setTeamDirty(true);
        // Rule: Team is strictly under one department, and only people in that department can be selected.
        // If department changes, clear previously selected members and team leader.
        setTeamForm(prev => ({
            ...prev,
            departmentId: newDeptId,
            teamLeaderId: '',
            memberUserIds: [],
        }));
        setTeamFormErrors(err => ({ ...err, departmentId: '' }));
        if (newDeptId) {
            fetchDeptEmployees(newDeptId);
        } else {
            setDeptEmployees([]);
        }
    };

    const validateTeamForm = () => {
        const errors: Record<string, string> = {};
        if (!teamForm.name.trim()) {
            errors.name = 'Team name is required.';
        } else if (teamForm.name.trim().length > 100) {
            errors.name = 'Team name cannot exceed 100 characters.';
        } else {
            const exists = teams.some(t =>
                t.name.trim().toLowerCase() === teamForm.name.trim().toLowerCase() &&
                t.id !== editingTeam?.id
            );
            if (exists) {
                errors.name = 'A team with this name already exists.';
            }
        }

        if (!teamForm.departmentId) {
            errors.departmentId = 'Department is required. A team must belong to one specific department.';
        }

        return errors;
    };

    const executeSaveTeam = async () => {
        setActionLoading(true);
        try {
            if (!editingTeam) {
                await api.post('/api/Team', {
                    name: teamForm.name.trim(),
                    departmentId: teamForm.departmentId,
                    teamLeaderId: teamForm.teamLeaderId || null,
                    description: teamForm.description.trim() || undefined,
                    memberUserIds: teamForm.memberUserIds,
                });
                toastSuccess('Team created successfully!');
            } else {
                await api.put(`/api/Team/${editingTeam.id}`, {
                    name: teamForm.name.trim(),
                    departmentId: teamForm.departmentId,
                    teamLeaderId: teamForm.teamLeaderId || null,
                    description: teamForm.description.trim() || undefined,
                    isActive: teamForm.isActive,
                });

                // Reconcile members
                const existingMemberIds = (editingTeam.members || []).map(m => m.userId);
                const addedIds = teamForm.memberUserIds.filter(id => !existingMemberIds.includes(id));
                const removedIds = existingMemberIds.filter(id => !teamForm.memberUserIds.includes(id));

                if (addedIds.length > 0) {
                    await api.post(`/api/Team/${editingTeam.id}/members`, { memberUserIds: addedIds });
                }

                for (const removedId of removedIds) {
                    await api.delete(`/api/Team/${editingTeam.id}/members/${removedId}`);
                }

                toastSuccess('Team updated successfully!');
            }

            setTeamDirty(false);
            setIsCreateTeamOpen(false);
            setEditingTeam(null);
            fetchTeams(teamDeptFilter || undefined);
        } catch (e: any) {
            const msg = e.response?.data?.message || e.message || 'Failed to save team.';
            toastError(msg);
            setTeamFormErrors(prev => ({ ...prev, api: msg }));
        } finally {
            setActionLoading(false);
        }
    };

    const handleSaveTeam = (e: React.FormEvent) => {
        e.preventDefault();
        const errors = validateTeamForm();
        if (Object.keys(errors).length > 0) {
            setTeamFormErrors(errors);
            return;
        }

        const deptName = departments.find(d => d.departmentId === teamForm.departmentId)?.name || '—';
        const leaderName = deptEmployees.find(e => e.id === teamForm.teamLeaderId)?.fullName || 'None (Optional)';

        setConfirmModal({
            isOpen: true,
            variant: 'info',
            icon: 'ti-users',
            title: editingTeam ? 'Confirm Team Update' : 'Confirm Team Creation',
            description: (
                <div>
                    <p style={{ margin: '0 0 10px 0' }}>Are you sure you want to {editingTeam ? 'update' : 'create'} this team?</p>
                    <div style={{ padding: '10px 14px', background: 'var(--bg-secondary, #f8fafc)', borderRadius: 8, fontSize: 12, lineHeight: 1.8 }}>
                        <div><strong>Team Name:</strong> {teamForm.name.trim()}</div>
                        <div><strong>Department:</strong> {deptName}</div>
                        <div><strong>Team Leader:</strong> {leaderName}</div>
                        <div><strong>Members:</strong> {teamForm.memberUserIds.length} employee(s) assigned</div>
                    </div>
                </div>
            ),
            confirmLabel: editingTeam ? 'Yes, Update Team' : 'Yes, Create Team',
            onConfirm: async () => {
                setConfirmModal(CONFIRM_CLOSED);
                await executeSaveTeam();
            },
        });
    };

    const confirmToggleTeamStatus = (team: TeamResponseDTO) => {
        const currentlyActive = team.isActive;
        const activate = !currentlyActive;
        setConfirmModal({
            isOpen: true,
            variant: activate ? 'success' : 'warning',
            icon: activate ? 'ti-check' : 'ti-alert-triangle',
            title: `${activate ? 'Activate' : 'Deactivate'} Team?`,
            description: (
                <>
                    Are you sure you want to <strong>{activate ? 'activate' : 'deactivate'}</strong> the team <strong>{team.name}</strong>?
                </>
            ),
            notice: !activate ? 'Deactivated teams will not receive new task assignments.' : undefined,
            confirmLabel: activate ? 'Activate' : 'Deactivate',
            onConfirm: async () => {
                setActionLoading(true);
                try {
                    await api.put(`/api/Team/${team.id}`, {
                        name: team.name,
                        departmentId: team.departmentId,
                        description: team.description,
                        isActive: activate,
                    });
                    toastSuccess(`Team ${activate ? 'activated' : 'deactivated'}.`);
                    setConfirmModal(CONFIRM_CLOSED);
                    fetchTeams(teamDeptFilter || undefined);
                } catch (e: any) {
                    toastError(e.response?.data?.message || e.message || 'Failed to update team status.');
                    setConfirmModal(CONFIRM_CLOSED);
                } finally {
                    setActionLoading(false);
                }
            },
        });
    };

    const confirmDeleteTeam = (team: TeamResponseDTO) => {
        setConfirmModal({
            isOpen: true,
            variant: 'danger',
            icon: 'ti-trash',
            title: `Delete Team: ${team.name}?`,
            description: (
                <>
                    Permanently delete team <strong>{team.name}</strong>?
                    All {team.members?.length ?? 0} assigned member(s) will be unassigned from this team.
                </>
            ),
            confirmLabel: 'Delete Team',
            onConfirm: async () => {
                setActionLoading(true);
                try {
                    await api.delete(`/api/Team/${team.id}`);
                    toastSuccess('Team deleted successfully.');
                    setConfirmModal(CONFIRM_CLOSED);
                    fetchTeams(teamDeptFilter || undefined);
                } catch (e: any) {
                    toastError(e.response?.data?.message || e.message || 'Failed to delete team.');
                    setConfirmModal(CONFIRM_CLOSED);
                } finally {
                    setActionLoading(false);
                }
            },
        });
    };

    const renderTeamFormBody = () => {
        const isEditing = !!editingTeam;
        const currentEditingTeamId = editingTeam?.id;

        // Map userId -> teamName for members already assigned to other teams
        const memberOtherTeamMap = new Map<string, string>();
        teams.forEach(t => {
            if (t.id !== currentEditingTeamId) {
                t.members?.forEach(m => {
                    memberOtherTeamMap.set(m.userId, t.name);
                });
            }
        });

        // Filter deptEmployees by teamMemberSearch
        const filteredEmployees = deptEmployees.filter(emp => {
            if (!teamMemberSearch.trim()) return true;
            const q = teamMemberSearch.toLowerCase();
            return (
                emp.fullName.toLowerCase().includes(q) ||
                (emp.employeeNumber && emp.employeeNumber.toLowerCase().includes(q)) ||
                (emp.jobPositionName && emp.jobPositionName.toLowerCase().includes(q)) ||
                (emp.role && emp.role.toLowerCase().includes(q))
            );
        });

        const selectedCount = teamForm.memberUserIds.length;
        const selectableCount = deptEmployees.filter(e => !memberOtherTeamMap.has(e.id)).length;

        const toggleMember = (userId: string) => {
            setTeamDirty(true);
            setTeamForm(prev => {
                const exists = prev.memberUserIds.includes(userId);
                const next = exists
                    ? prev.memberUserIds.filter(id => id !== userId)
                    : [...prev.memberUserIds, userId];
                const nextLeader = (exists && prev.teamLeaderId === userId) ? '' : prev.teamLeaderId;
                return { ...prev, memberUserIds: next, teamLeaderId: nextLeader };
            });
        };

        const handleSelectAllAvailable = () => {
            setTeamDirty(true);
            const availableIds = deptEmployees
                .filter(e => !memberOtherTeamMap.has(e.id))
                .map(e => e.id);
            setTeamForm(prev => ({
                ...prev,
                memberUserIds: Array.from(new Set([...prev.memberUserIds, ...availableIds])),
            }));
        };

        const handleDeselectAll = () => {
            setTeamDirty(true);
            setTeamForm(prev => ({ ...prev, memberUserIds: [], teamLeaderId: '' }));
        };

        return (
            <div className="rm2-team-form-grid">
                {/* ── Column 1: Team Details & Leadership ── */}
                <div className="fm-section rm2-team-section-card">
                    <h5 className="fm-section-title">Team Details &amp; Leadership</h5>
                    <div className="rm2-form-body">
                        {/* Team Name */}
                        <div className="fm-field">
                            <label className="fm-label">
                                Team Name <span className="rm2-req">*</span>
                            </label>
                            <input
                                type="text"
                                className={`fm-input${teamFormErrors.name ? ' rm2-input--error' : ''}`}
                                placeholder="e.g. Frontend Squad, Dispatch Alpha"
                                value={teamForm.name}
                                maxLength={100}
                                onChange={e => {
                                    setTeamDirty(true);
                                    setTeamForm(f => ({ ...f, name: e.target.value }));
                                    setTeamFormErrors(err => ({ ...err, name: '' }));
                                }}
                            />
                            <div className="rm2-field-footer">
                                {teamFormErrors.name ? (
                                    <span className="rm2-field-error"><AlertCircle size={11} /> {teamFormErrors.name}</span>
                                ) : (
                                    <span className="rm2-field-hint">Must be unique within the organization.</span>
                                )}
                                <span className="rm2-char-count">{teamForm.name.length}/100</span>
                            </div>
                        </div>

                        {/* Department Selection */}
                        <div className="fm-field">
                            <label className="fm-label">
                                Department <span className="rm2-req">*</span>
                            </label>
                            <select
                                className={`fm-input${teamFormErrors.departmentId ? ' rm2-input--error' : ''}`}
                                value={teamForm.departmentId}
                                onChange={e => handleTeamDeptChange(e.target.value)}
                            >
                                <option value="">— Select Department —</option>
                                {/* Account-creation hierarchy departments only; keep an edited team's current department selectable. */}
                                {(() => {
                                    const activeHierarchyDepts = filterHierarchyDepartments(
                                        departments.filter(d => d.status === 'Active' || d.isActive !== false)
                                    );
                                    const currentEditedDept = teamForm.departmentId && !activeHierarchyDepts.some(d => d.departmentId === teamForm.departmentId)
                                        ? departments.filter(d => d.departmentId === teamForm.departmentId)
                                        : [];
                                    return [...activeHierarchyDepts, ...currentEditedDept].map(d => (
                                        <option key={d.departmentId} value={d.departmentId}>
                                            {d.name} {d.code ? `(${d.code})` : ''}
                                        </option>
                                    ));
                                })()}
                            </select>
                            {teamFormErrors.departmentId ? (
                                <span className="rm2-field-error"><AlertCircle size={11} /> {teamFormErrors.departmentId}</span>
                            ) : (
                                <span className="rm2-field-hint">
                                    <Info size={11} /> Teams belong strictly to one department. Changing the department updates available employees.
                                </span>
                            )}
                        </div>

                        {/* Team Leader Selection */}
                        <div className="fm-field">
                            <label className="fm-label">
                                Team Leader <span className="rm2-field-optional">(optional)</span>
                            </label>
                            <select
                                className="fm-input"
                                value={teamForm.teamLeaderId}
                                disabled={!teamForm.departmentId}
                                onChange={e => {
                                    const leaderId = e.target.value;
                                    setTeamDirty(true);
                                    setTeamForm(prev => {
                                        const nextMembers = leaderId && !prev.memberUserIds.includes(leaderId)
                                            ? [...prev.memberUserIds, leaderId]
                                            : prev.memberUserIds;
                                        return { ...prev, teamLeaderId: leaderId, memberUserIds: nextMembers };
                                    });
                                }}
                            >
                                <option value="">— Select Team Leader (Optional) —</option>
                                {deptEmployees.map(emp => {
                                    const posOrRole = (emp.jobPositionName && emp.jobPositionName !== '—' && emp.jobPositionName !== '-')
                                        ? emp.jobPositionName
                                        : (emp.role && emp.role !== '—' && emp.role !== '-' ? emp.role : '');
                                    return (
                                        <option key={emp.id} value={emp.id}>
                                            {emp.fullName}{posOrRole ? ` (${posOrRole})` : ''}
                                        </option>
                                    );
                                })}
                            </select>
                            {!teamForm.departmentId ? (
                                <span className="rm2-field-hint">
                                    <Info size={11} /> Please select a department first to assign a team leader.
                                </span>
                            ) : (
                                <span className="rm2-field-hint">
                                    <Info size={11} /> Team Leader is automatically added to team members.
                                </span>
                            )}
                        </div>

                        {/* Description */}
                        <div className="fm-field">
                            <label className="fm-label">
                                Description <span className="rm2-field-optional">(optional)</span>
                            </label>
                            <textarea
                                className="fm-input"
                                rows={3}
                                style={{ height: 'auto', padding: '8px 12px', resize: 'vertical' }}
                                placeholder="Describe the team's operational scope or focus…"
                                value={teamForm.description}
                                maxLength={500}
                                onChange={e => {
                                    setTeamDirty(true);
                                    setTeamForm(f => ({ ...f, description: e.target.value }));
                                }}
                            />
                            <div className="rm2-field-footer">
                                <span />
                                <span className="rm2-char-count">{teamForm.description.length}/500</span>
                            </div>
                        </div>

                        {/* Status (if editing) */}
                        {isEditing && (
                            <div className="fm-field">
                                <label className="fm-label">Status</label>
                                <select
                                    className="fm-input"
                                    value={teamForm.isActive ? 'Active' : 'Inactive'}
                                    onChange={e => {
                                        setTeamDirty(true);
                                        setTeamForm(f => ({ ...f, isActive: e.target.value === 'Active' }));
                                    }}
                                >
                                    <option value="Active">Active</option>
                                    <option value="Inactive">Inactive</option>
                                </select>
                            </div>
                        )}
                    </div>
                </div>

                {/* ── Column 2: Department Members Selection ── */}
                <div className="fm-section rm2-team-section-card">
                    <h5 className="fm-section-title" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                            <Users size={14} /> Department Members
                        </span>
                        <span className="rm2-selected-pill">{selectedCount} selected</span>
                    </h5>

                    {!teamForm.departmentId ? (
                        <div className="rm2-team-no-dept-notice">
                            <AlertCircle size={15} />
                            <span>Please select a department on the left to view and assign department employees.</span>
                        </div>
                    ) : (
                        <div className="rm2-team-members-box">
                            <div className="rm2-team-members-header">
                                <div className="rm2-team-search-wrap">
                                    <Search size={14} className="rm2-team-search-icon" />
                                    <input
                                        type="text"
                                        className="rm2-team-search-input"
                                        placeholder="Search employees by name, role, or ID…"
                                        value={teamMemberSearch}
                                        onChange={e => setTeamMemberSearch(e.target.value)}
                                    />
                                </div>
                                <div className="rm2-team-bulk-actions">
                                    <button
                                        type="button"
                                        className="rm2-btn-link"
                                        onClick={handleSelectAllAvailable}
                                        disabled={selectableCount === 0 || selectedCount === selectableCount}
                                    >
                                        Select All ({selectableCount})
                                    </button>
                                    <span style={{ color: 'var(--border)' }}>|</span>
                                    <button
                                        type="button"
                                        className="rm2-btn-link"
                                        onClick={handleDeselectAll}
                                        disabled={selectedCount === 0}
                                    >
                                        Deselect All
                                    </button>
                                </div>
                            </div>

                            {deptEmployeesLoading ? (
                                <div className="rm2-team-members-loading">
                                    <Loader2 size={16} className="spinner" />
                                    <span>Loading department employees…</span>
                                </div>
                            ) : deptEmployees.length === 0 ? (
                                <div className="rm2-team-members-empty">
                                    <Info size={15} />
                                    <span>No active employees found in this department.</span>
                                </div>
                            ) : filteredEmployees.length === 0 ? (
                                <div className="rm2-team-members-empty">
                                    <span>No employees match "{teamMemberSearch}".</span>
                                </div>
                            ) : (
                                <div className="rm2-team-members-list">
                                    {filteredEmployees.map(emp => {
                                        const otherTeamName = memberOtherTeamMap.get(emp.id);
                                        const isTaken = !!otherTeamName;
                                        const isChecked = teamForm.memberUserIds.includes(emp.id);
                                        const initials = emp.fullName
                                            .split(' ')
                                            .map(n => n[0])
                                            .join('')
                                            .slice(0, 2)
                                            .toUpperCase();

                                        return (
                                            <div
                                                key={emp.id}
                                                className={`rm2-member-row${isChecked ? ' rm2-member-row--selected' : ''}${isTaken ? ' rm2-member-row--taken' : ''}`}
                                                onClick={() => {
                                                    if (!isTaken) toggleMember(emp.id);
                                                }}
                                            >
                                                <input
                                                    type="checkbox"
                                                    checked={isChecked}
                                                    disabled={isTaken}
                                                    onChange={() => { }}
                                                    onClick={e => e.stopPropagation()}
                                                    onChangeCapture={() => {
                                                        if (!isTaken) toggleMember(emp.id);
                                                    }}
                                                />
                                                <div className="rm2-member-avatar">{initials}</div>
                                                <div className="rm2-member-info">
                                                    <div className="rm2-member-name">
                                                        <span>{emp.fullName}</span>
                                                        {emp.employeeNumber && (
                                                            <span className="rm2-member-empnum">#{emp.employeeNumber}</span>
                                                        )}
                                                        {emp.id === teamForm.teamLeaderId && (
                                                            <span className="rm2-status-pill rm2-status-pill--active" style={{ fontSize: 10, padding: '2px 6px', marginLeft: 6 }}>
                                                                Leader
                                                            </span>
                                                        )}
                                                    </div>
                                                    <div className="rm2-member-sub">
                                                        {(emp.jobPositionName && emp.jobPositionName !== '—' && emp.jobPositionName !== '-')
                                                            ? emp.jobPositionName
                                                            : (emp.role && emp.role !== '—' && emp.role !== '-' ? emp.role : 'Employee')}
                                                    </div>
                                                </div>
                                                {isTaken && (
                                                    <span className="rm2-taken-tag" title={`Already assigned to team "${otherTeamName}"`}>
                                                        In: {otherTeamName}
                                                    </span>
                                                )}
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    )}
                    <span className="rm2-field-hint" style={{ marginTop: 8 }}>
                        <Info size={11} /> Only employees belonging to this department can be selected. Employees can belong to at most one team.
                    </span>
                </div>
            </div>
        );
    };

    // ─── Stats per sub-tab ────────────────────────────────────────────────────

    const systemRoles = roles.filter(r => r.isSystemDefined).length;
    const customRoles = roles.filter(r => !r.isSystemDefined).length;
    const activeDepts = departments.filter(d => d.status === 'Active' || d.isActive !== false).length;
    const activePositions = positions.filter(p => p.status === 'Active' || p.isActive !== false).length;

    // ─── Shared form helpers ──────────────────────────────────────────────────

    const setDeptField = <K extends keyof typeof deptForm>(key: K, value: typeof deptForm[K]) => {
        setDeptDirty(true);
        setDeptForm(f => ({ ...f, [key]: value }));
        setDeptFormErrors(p => ({ ...p, [key]: '' }));
    };

    const setPosField = <K extends keyof typeof posForm>(key: K, value: typeof posForm[K]) => {
        setPosDirty(true);
        setPosForm(f => ({ ...f, [key]: value }));
        setPosFormErrors(p => ({ ...p, [key]: '' }));
    };

    // ─── Render ───────────────────────────────────────────────────────────────

    // Shared dept form body (used in both create & edit modals)
    const renderDeptFormBody = () => (
        <div className="rm2-form-body">
            {/* Row 1: Name + Code */}
            <div className="rm2-field-row">
                <div className="rm2-field">
                    <label className="rm2-form-label">
                        Department Name <span className="rm2-req">*</span>
                    </label>
                    <input
                        type="text"
                        className={`form-input${deptFormErrors.name ? ' rm2-input--error' : ''}`}
                        placeholder="e.g. Human Resources"
                        value={deptForm.name}
                        maxLength={100}
                        onChange={e => setDeptField('name', e.target.value)}
                    />
                    <div className="rm2-field-footer">
                        {deptFormErrors.name
                            ? <span className="rm2-field-error"><AlertCircle size={11} /> {deptFormErrors.name}</span>
                            : <span className="rm2-field-hint">Letters, numbers, and spaces only.</span>
                        }
                        <span className="rm2-char-count">{deptForm.name.length}/100</span>
                    </div>
                </div>
                <div className="rm2-field rm2-field--sm">
                    <label className="rm2-form-label">
                        Code <span className="rm2-req">*</span>
                    </label>
                    <input
                        type="text"
                        className={`form-input${deptFormErrors.code ? ' rm2-input--error' : ''}`}
                        placeholder="e.g. HR"
                        value={deptForm.code}
                        maxLength={20}
                        onChange={e => setDeptField('code', e.target.value.toUpperCase())}
                    />
                    <div className="rm2-field-footer">
                        {deptFormErrors.code
                            ? <span className="rm2-field-error"><AlertCircle size={11} /> {deptFormErrors.code}</span>
                            : <span className="rm2-field-hint">Alphanumeric only.</span>
                        }
                        <span className="rm2-char-count">{deptForm.code.length}/20</span>
                    </div>
                </div>
            </div>

            {/* Row 2: Description */}
            <div className="rm2-field">
                <label className="rm2-form-label">Description</label>
                <textarea
                    className={`form-input${deptFormErrors.description ? ' rm2-input--error' : ''}`}
                    rows={3}
                    placeholder="Describe this department's purpose and scope…"
                    value={deptForm.description}
                    maxLength={500}
                    onChange={e => setDeptField('description', e.target.value)}
                />
                <div className="rm2-field-footer">
                    {deptFormErrors.description
                        ? <span className="rm2-field-error"><AlertCircle size={11} /> {deptFormErrors.description}</span>
                        : <span />
                    }
                    <span className="rm2-char-count">{deptForm.description.length}/500</span>
                </div>
            </div>

            {/* Row 3: Department Head + Status */}
            <div className="rm2-field-row">
                <div className="rm2-field">
                    <label className="rm2-form-label">
                        Department Head
                        <span className="rm2-field-optional"> (optional)</span>
                    </label>
                    <SearchableSelect
                        value={deptForm.headEmployeeId}
                        onChange={val => setDeptField('headEmployeeId', val)}
                        disabled={employeesLoading}
                        placeholder={employeesLoading ? 'Loading employees…' : '— None —'}
                        searchPlaceholder="Search employees..."
                        options={employees.map(emp => ({
                            value: emp.employeeId,
                            label: emp.fullName,
                            sublabel: emp.jobPositionName
                        }))}
                        width="100%"
                    />
                    <span className="rm2-field-hint"><Info size={11} /> Select an active employee to lead this department.</span>
                </div>
                <div className="rm2-field rm2-field--sm">
                    <label className="rm2-form-label">
                        Status <span className="rm2-req">*</span>
                    </label>
                    <select
                        className="form-input"
                        value={deptForm.status}
                        onChange={e => setDeptField('status', e.target.value as 'Active' | 'Inactive')}
                    >
                        <option value="Active">Active</option>
                        <option value="Inactive">Inactive</option>
                    </select>
                </div>
            </div>

            {/* Row 4: Effective Date */}
            <div className="rm2-field rm2-field--half">
                <label className="rm2-form-label">
                    <Calendar size={13} className="rm2-label-icon" />
                    Effective Date <span className="rm2-req">*</span>
                </label>
                <input
                    type="date"
                    className={`form-input${deptFormErrors.effectiveDate ? ' rm2-input--error' : ''}`}
                    value={deptForm.effectiveDate}
                    onChange={e => setDeptField('effectiveDate', e.target.value)}
                />
                {deptFormErrors.effectiveDate && (
                    <span className="rm2-field-error"><AlertCircle size={11} /> {deptFormErrors.effectiveDate}</span>
                )}
            </div>
        </div>
    );

    // Shared position form body
    const renderPosFormBody = () => (
        <div className="rm2-form-body">
            {/* Row 1: Title + Code */}
            <div className="rm2-field-row">
                <div className="rm2-field">
                    <label className="rm2-form-label">
                        Position Title <span className="rm2-req">*</span>
                    </label>
                    <input
                        type="text"
                        className={`form-input${posFormErrors.name ? ' rm2-input--error' : ''}`}
                        placeholder="e.g. Operations Manager"
                        value={posForm.name}
                        maxLength={100}
                        onChange={e => setPosField('name', e.target.value)}
                    />
                    <div className="rm2-field-footer">
                        {posFormErrors.name
                            ? <span className="rm2-field-error"><AlertCircle size={11} /> {posFormErrors.name}</span>
                            : <span className="rm2-field-hint">Must be unique within the selected department.</span>
                        }
                        <span className="rm2-char-count">{posForm.name.length}/100</span>
                    </div>
                </div>
                <div className="rm2-field rm2-field--sm">
                    <label className="rm2-form-label">
                        Code <span className="rm2-req">*</span>
                    </label>
                    <input
                        type="text"
                        className={`form-input${posFormErrors.code ? ' rm2-input--error' : ''}`}
                        placeholder="e.g. OPS-MGR"
                        value={posForm.code}
                        maxLength={20}
                        onChange={e => setPosField('code', e.target.value.toUpperCase())}
                    />
                    <div className="rm2-field-footer">
                        {posFormErrors.code
                            ? <span className="rm2-field-error"><AlertCircle size={11} /> {posFormErrors.code}</span>
                            : <span />
                        }
                        <span className="rm2-char-count">{posForm.code.length}/20</span>
                    </div>
                </div>
            </div>

            {/* Row 2: Department */}
            <div className="rm2-field">
                <label className="rm2-form-label">
                    Department <span className="rm2-req">*</span>
                </label>
                <div className="rm2-dept-select-wrap">
                    <select
                        className={`form-input rm2-dept-select${posFormErrors.departmentId ? ' rm2-input--error' : ''}`}
                        value={showQuickDept ? '__create__' : posForm.departmentId}
                        onChange={e => {
                            if (e.target.value === '__create__') {
                                setShowQuickDept(true);
                                setPosField('departmentId', '');
                            } else {
                                setShowQuickDept(false);
                                setPosField('departmentId', e.target.value);
                            }
                        }}
                    >
                        <option value="">— Select a department —</option>
                        {departments
                            .filter(d => d.status === 'Active' || d.isActive !== false)
                            .map(d => (
                                <option key={d.departmentId} value={d.departmentId}>{d.name}</option>
                            ))
                        }
                        <option value="__create__" className="rm2-create-option">+ Create New Department</option>
                    </select>
                    {!showQuickDept && (
                        <button type="button" className="rm2-dept-add-btn" onClick={() => setShowQuickDept(true)} title="Create new department">
                            <Plus size={14} />
                        </button>
                    )}
                </div>
                {posFormErrors.departmentId && (
                    <span className="rm2-field-error"><AlertCircle size={11} /> {posFormErrors.departmentId}</span>
                )}
                {departments.filter(d => d.status === 'Active' || d.isActive !== false).length === 0 && !showQuickDept && (
                    <span className="rm2-field-hint" style={{ color: '#f59e0b' }}>
                        <AlertCircle size={11} /> No departments yet.
                    </span>
                )}

                {/* Inline quick-create department panel */}
                {showQuickDept && (
                    <div className="rm2-quick-create-panel">
                        <div className="rm2-quick-create-header">
                            <Building2 size={13} />
                            <span>Quick Create Department</span>
                            <button type="button" className="rm2-quick-create-close" onClick={() => { setShowQuickDept(false); setQuickDeptErrors({}); }}>
                                ✕
                            </button>
                        </div>
                        <div className="rm2-quick-create-body">
                            <div className="rm2-quick-row">
                                <div className="rm2-quick-field">
                                    <label className="rm2-form-label">Name <span className="rm2-req">*</span></label>
                                    <input
                                        type="text"
                                        className={`form-input${quickDeptErrors.name ? ' rm2-input--error' : ''}`}
                                        placeholder="e.g. Human Resources"
                                        value={quickDeptForm.name}
                                        onChange={e => setQuickDeptForm(f => ({ ...f, name: e.target.value }))}
                                    />
                                    {quickDeptErrors.name && <span className="rm2-field-error"><AlertCircle size={11} /> {quickDeptErrors.name}</span>}
                                </div>
                                <div className="rm2-quick-field rm2-quick-field--sm">
                                    <label className="rm2-form-label">Code <span className="rm2-req">*</span></label>
                                    <input
                                        type="text"
                                        className={`form-input${quickDeptErrors.code ? ' rm2-input--error' : ''}`}
                                        placeholder="e.g. HR"
                                        maxLength={20}
                                        value={quickDeptForm.code}
                                        onChange={e => setQuickDeptForm(f => ({ ...f, code: e.target.value.toUpperCase() }))}
                                    />
                                    {quickDeptErrors.code && <span className="rm2-field-error"><AlertCircle size={11} /> {quickDeptErrors.code}</span>}
                                </div>
                                <div className="rm2-quick-field rm2-quick-field--sm">
                                    <label className="rm2-form-label">Effective Date <span className="rm2-req">*</span></label>
                                    <input
                                        type="date"
                                        className={`form-input${quickDeptErrors.effectiveDate ? ' rm2-input--error' : ''}`}
                                        value={quickDeptForm.effectiveDate}
                                        onChange={e => setQuickDeptForm(f => ({ ...f, effectiveDate: e.target.value }))}
                                    />
                                    {quickDeptErrors.effectiveDate && <span className="rm2-field-error"><AlertCircle size={11} /> {quickDeptErrors.effectiveDate}</span>}
                                </div>
                            </div>
                            {quickDeptErrors.api && <span className="rm2-field-error"><AlertCircle size={11} /> {quickDeptErrors.api}</span>}
                            <div className="rm2-quick-create-actions">
                                <button type="button" className="rm2-btn rm2-btn--ghost rm2-btn--sm" onClick={() => { setShowQuickDept(false); setQuickDeptErrors({}); }}>
                                    Cancel
                                </button>
                                <button type="button" className="rm2-btn rm2-btn--primary rm2-btn--sm" onClick={handleQuickCreateDept} disabled={quickDeptLoading}>
                                    {quickDeptLoading ? <><Loader2 size={12} className="rm2-spin" /> Creating…</> : <><Plus size={12} /> Create Department</>}
                                </button>
                            </div>
                        </div>
                    </div>
                )}
            </div>


            {/* Row 3: Employment Type + Position Level */}
            <div className="rm2-field-row">
                <div className="rm2-field">
                    <label className="rm2-form-label">
                        Employment Type <span className="rm2-req">*</span>
                    </label>
                    <select
                        className="form-input"
                        value={posForm.employmentType}
                        onChange={e => setPosField('employmentType', e.target.value as EmploymentType)}
                    >
                        {EMPLOYMENT_TYPES.map(t => (
                            <option key={t} value={t}>{t}</option>
                        ))}
                    </select>
                </div>
                <div className="rm2-field">
                    <label className="rm2-form-label">
                        Position Level <span className="rm2-req">*</span>
                    </label>
                    <select
                        className="form-input"
                        value={posForm.positionLevel}
                        onChange={e => setPosField('positionLevel', e.target.value as PositionLevel)}
                    >
                        {POSITION_LEVELS.map(l => (
                            <option key={l} value={l}>{l}</option>
                        ))}
                    </select>
                </div>
            </div>

            {/* Row 4: Reporting Position */}
            <div className="rm2-field">
                <label className="rm2-form-label">
                    Reporting Position
                    <span className="rm2-field-optional"> (optional)</span>
                </label>
                <select
                    className="form-input"
                    value={posForm.reportsToId}
                    onChange={e => setPosField('reportsToId', e.target.value)}
                >
                    <option value="">— None (top-level position) —</option>
                    {positions
                        .filter(p => p.jobPositionId !== editingPos?.jobPositionId && (p.status === 'Active' || p.isActive !== false))
                        .map(p => (
                            <option key={p.jobPositionId} value={p.jobPositionId}>
                                {p.name} ({p.departmentName})
                            </option>
                        ))
                    }
                </select>
                <span className="rm2-field-hint"><Info size={11} /> Defines the organizational reporting hierarchy.</span>
            </div>

            {/* Row 5: Description */}
            <div className="rm2-field">
                <label className="rm2-form-label">Description</label>
                <textarea
                    className={`form-input${posFormErrors.description ? ' rm2-input--error' : ''}`}
                    rows={3}
                    placeholder="Describe this position's responsibilities and scope…"
                    value={posForm.description}
                    maxLength={1000}
                    onChange={e => setPosField('description', e.target.value)}
                />
                <div className="rm2-field-footer">
                    {posFormErrors.description
                        ? <span className="rm2-field-error"><AlertCircle size={11} /> {posFormErrors.description}</span>
                        : <span />
                    }
                    <span className="rm2-char-count">{posForm.description.length}/1,000</span>
                </div>
            </div>

            {/* Row 6: Status + Effective Date */}
            <div className="rm2-field-row">
                <div className="rm2-field rm2-field--sm">
                    <label className="rm2-form-label">
                        Status <span className="rm2-req">*</span>
                    </label>
                    <select
                        className="form-input"
                        value={posForm.status}
                        onChange={e => setPosField('status', e.target.value as 'Active' | 'Inactive')}
                    >
                        <option value="Active">Active</option>
                        <option value="Inactive">Inactive</option>
                    </select>
                </div>
                <div className="rm2-field">
                    <label className="rm2-form-label">
                        <Calendar size={13} className="rm2-label-icon" />
                        Effective Date <span className="rm2-req">*</span>
                    </label>
                    <input
                        type="date"
                        className={`form-input${posFormErrors.effectiveDate ? ' rm2-input--error' : ''}`}
                        value={posForm.effectiveDate}
                        onChange={e => setPosField('effectiveDate', e.target.value)}
                    />
                    {posFormErrors.effectiveDate && (
                        <span className="rm2-field-error"><AlertCircle size={11} /> {posFormErrors.effectiveDate}</span>
                    )}
                </div>
            </div>
        </div>
    );

    return (
        <div className="rm2-root">

            {/* ── Sub-tab Navigation ── */}
            {!singleSection && (
                <div className="rm2-underline-tabs" role="tablist">
                    {[
                        { key: 'overview', label: 'Overview & Logs', dot: '#64748b', count: auditEntries.length },
                        { key: 'roles', label: 'Roles & Permissions', dot: '#2563eb', count: roles.length },
                        { key: 'departments', label: 'Departments', dot: '#7c3aed', count: departments.length },
                        ...(!hideTeamsTab ? [{ key: 'teams', label: 'Teams', dot: '#00A99D', count: teams.length }] : []),
                        { key: 'positions', label: 'Job Positions', dot: '#f59e0b', count: positions.length },
                        { key: 'client-accounts', label: 'Client Accounts', dot: '#10b981', count: clientAccounts.length },
                    ].map(tab => {
                        const isActive = subTab === tab.key;
                        return (
                            <button
                                key={tab.key}
                                type="button"
                                role="tab"
                                aria-selected={isActive}
                                className={`rm2-underline-tab${isActive ? ' rm2-underline-tab--active' : ''}`}
                                onClick={() => setSubTab(tab.key as SubTab)}
                            >
                                <span className="rm2-underline-tab__dot" style={{ background: tab.dot }} />
                                <span>{tab.label}</span>
                                {tab.count > 0 && <span className="rm2-underline-tab__count">{tab.count}</span>}
                            </button>
                        );
                    })}
                </div>
            )}
            {/* ─────────────────────────────── ROLES TAB ────────────────────── */}
            {subTab === 'roles' && (
                <>
                    <div className="rm2-stats-grid">
                        <StatusCard icon={<Shield size={18} />} label="Total Roles" value={roles.length} subtext={`${systemRoles} system · ${customRoles} custom`} variant="teal" />
                        <StatusCard icon={<Settings size={18} />} label="Custom Roles" value={customRoles} subtext="Created by administrators" variant="warning" />
                        <StatusCard icon={<Lock size={18} />} label="System Roles" value={systemRoles} subtext="Protected by the system" variant="success" />
                        <StatusCard icon={<Key size={18} />} label="Total Permissions" value={permissions.length} subtext="Available across all roles" variant="info" />
                    </div>

                    <div className="rm2-split-layout">
                        {/* Left Master List */}
                        <div className="rm2-master-card">
                            <div className="rm2-master-header">
                                <div className="rm2-master-title-wrap">
                                    <div className="rm2-master-title-icon"><Layers size={15} /></div>
                                    <div>
                                        <h3 className="rm2-master-title">Roles</h3>
                                        <p className="rm2-master-subtitle">Search and select a role to view details.</p>
                                    </div>
                                </div>
                                <div className="rm2-master-controls">
                                    <select className="rm2-filter-select" value={roleFilter} onChange={e => { setRoleFilter(e.target.value as any); setRolePage(1); }}>
                                        <option value="all">Filter: All</option>
                                        <option value="system">System</option>
                                        <option value="custom">Custom</option>
                                    </select>
                                </div>
                            </div>

                            <div className="rm2-master-search">
                                <Search size={14} className="rm2-master-search__icon" />
                                <input type="text" className="rm2-master-search__input" placeholder="Search roles..." value={roleSearch} onChange={e => { setRoleSearch(e.target.value); setRolePage(1); }} />
                            </div>

                            <div className="rm2-master-list">
                                {rolesLoading ? (
                                    <div className="rm2-panel-empty"><Loader2 size={20} className="rm2-spin" /><span>Loading roles...</span></div>
                                ) : pagedRoles.length === 0 ? (
                                    <div className="rm2-panel-empty"><Shield size={22} /><span>No roles match your search.</span></div>
                                ) : pagedRoles.map(role => {
                                    const isSelected = selectedRole?.roleId === role.roleId;
                                    return (
                                        <button type="button" key={role.roleId} className={`rm2-master-item${isSelected ? ' rm2-master-item--selected' : ''}`} onClick={() => setSelectedRoleId(role.roleId)}>
                                            <div className="rm2-master-item__left">
                                                <div className={`rm2-master-item__icon ${role.isSystemDefined ? 'rm2-role-icon--system' : 'rm2-role-icon--custom'}`}>
                                                    <Shield size={14} />
                                                </div>
                                                <div className="rm2-master-item__text">
                                                    <div className="rm2-master-item__title">{role.name}</div>
                                                    <div className="rm2-master-item__sub">{role.description || 'No description'}</div>
                                                </div>
                                            </div>
                                            <div className="rm2-master-item__right">
                                                <RoleTypeBadge isSystem={role.isSystemDefined} />
                                                <span className="rm2-count-pill rm2-count-pill--purple">{role.permissions.length} permissions</span>
                                                <ChevronRight size={14} color="#94a3b8" />
                                            </div>
                                        </button>
                                    );
                                })}
                            </div>

                            <MasterPager total={filteredRoles.length} page={rolePage} totalPages={roleTotalPages} label="roles" onPageChange={setRolePage} />
                        </div>

                        {/* Right Detail Panel */}
                        <div className="rm2-detail-card">
                            {!selectedRole ? (
                                <div className="rm2-panel-empty"><Shield size={28} /><span>Select a role from the list to inspect its permissions and details.</span></div>
                            ) : (() => {
                                const groupedRolePerms = groupPermissions(selectedRole.permissions.map((p, i) => ({
                                    permissionId: String(i), name: p, description: permissions.find(mp => mp.name === p)?.description || p,
                                })));
                                const roleUsers = employees.filter(e => (e.jobPositionName || '').toLowerCase().includes(selectedRole.name.toLowerCase()));
                                return (
                                    <>
                                        <div className="rm2-detail-header">
                                            <div className="rm2-detail-header-top">
                                                <div className="rm2-detail-identity">
                                                    <div className={`rm2-detail-icon ${selectedRole.isSystemDefined ? 'rm2-role-icon--system' : 'rm2-role-icon--custom'}`}>
                                                        <Shield size={19} />
                                                    </div>
                                                    <div style={{ minWidth: 0 }}>
                                                        <h3 className="rm2-detail-title">{selectedRole.name}</h3>
                                                        <p className="rm2-detail-subtitle">{selectedRole.description || 'No description provided.'}</p>
                                                    </div>
                                                </div>
                                                <StatusBadge status={selectedRole.isSystemDefined ? 'System Role' : 'Custom Role'} />
                                            </div>
                                        </div>

                                        <div className="rm2-detail-tabs">
                                            <button type="button" className={`rm2-detail-tab${roleDetailTab === 'permissions' ? ' rm2-detail-tab--active' : ''}`} onClick={() => setRoleDetailTab('permissions')}>
                                                <Shield size={13} /> Permissions
                                            </button>
                                            <button type="button" className={`rm2-detail-tab${roleDetailTab === 'users' ? ' rm2-detail-tab--active' : ''}`} onClick={() => setRoleDetailTab('users')}>
                                                <Users size={13} /> Assigned Users
                                            </button>
                                        </div>

                                        {roleDetailTab === 'permissions' && (
                                            <>
                                                <div className="rm2-detail-section-head">
                                                    <div>
                                                        <h4 className="rm2-detail-section-title"><Lock size={13} /> Permissions</h4>
                                                        <p className="rm2-detail-section-sub">This role has {selectedRole.permissions.length} permissions across the system.</p>
                                                    </div>
                                                    <button type="button" className="rm2-btn-outline-sm" onClick={() => openViewRole(selectedRole)}>
                                                        View All <ChevronRight size={12} />
                                                    </button>
                                                </div>

                                                {Object.keys(groupedRolePerms).length === 0 ? (
                                                    <div className="rm2-panel-empty"><Key size={22} /><span>No permissions assigned to this role.</span></div>
                                                ) : (
                                                    <div className="rm2-info-grid">
                                                        {Object.entries(groupedRolePerms).map(([cat, perms]) => (
                                                            <div key={cat} className="rm2-info-card">
                                                                <div className="rm2-info-card__icon rm2-stat-icon--blue"><Key size={13} /></div>
                                                                <div className="rm2-info-card__body">
                                                                    <div className="rm2-info-card__top">
                                                                        <span className="rm2-info-card__title">{formatCategory(cat)}</span>
                                                                        <span className="rm2-count-pill rm2-count-pill--blue">{perms.length} permissions</span>
                                                                    </div>
                                                                    <div className="rm2-info-card__desc">{perms.slice(0, 2).map(p => getFriendlyName(p.name)).join(', ')}{perms.length > 2 ? ` +${perms.length - 2} more` : ''}</div>
                                                                </div>
                                                            </div>
                                                        ))}
                                                    </div>
                                                )}
                                            </>
                                        )}

                                        {roleDetailTab === 'users' && (
                                            roleUsers.length === 0 ? (
                                                <div className="rm2-panel-empty"><Users size={22} /><span>No matching employees found for this role.</span></div>
                                            ) : (
                                                <div className="rm2-info-grid">
                                                    {roleUsers.map(emp => (
                                                        <div key={emp.employeeId} className="rm2-info-card">
                                                            <div className="rm2-info-card__icon rm2-stat-icon--teal"><UserCheck size={13} /></div>
                                                            <div className="rm2-info-card__body">
                                                                <div className="rm2-info-card__title">{emp.fullName}</div>
                                                                <div className="rm2-info-card__desc">{emp.jobPositionName || selectedRole.name}</div>
                                                            </div>
                                                        </div>
                                                    ))}
                                                </div>
                                            )
                                        )}

                                        <div className="rm2-summary-banner">
                                            <div className="rm2-summary-banner__left">
                                                <div className="rm2-summary-banner__icon"><Shield size={16} /></div>
                                                <div>
                                                    <h4 className="rm2-summary-banner__title">Role Summary</h4>
                                                    <p className="rm2-summary-banner__text">
                                                        {selectedRole.description || `This role grants ${selectedRole.permissions.length} permissions across ${Object.keys(groupedRolePerms).length} modules.`}
                                                    </p>
                                                </div>
                                            </div>
                                        </div>
                                    </>
                                );
                            })()}
                        </div>
                    </div>
                </>
            )}

            {/* ───────────────────────────── DEPARTMENTS TAB ────────────────── */}
            {subTab === 'departments' && (
                <>
                    <div className="rm2-stats-grid">
                        <StatusCard icon={<Building2 size={18} />} label="Total Departments" value={departments.length} subtext="In the organization" variant="teal" />
                        <StatusCard icon={<CheckCircle2 size={18} />} label="Active Departments" value={activeDepts} subtext="Currently operational" variant="success" />
                        <StatusCard icon={<XCircle size={18} />} label="Inactive Departments" value={departments.length - activeDepts} subtext="Deactivated units" variant="warning" />
                        <StatusCard icon={<Briefcase size={18} />} label="Total Positions" value={positions.length || '—'} subtext="Across all departments" variant="info" />
                    </div>

                    <div className="rm2-split-layout">
                        <div className="rm2-master-card">
                            <div className="rm2-master-header">
                                <div className="rm2-master-title-wrap">
                                    <div className="rm2-master-title-icon"><Building2 size={15} /></div>
                                    <div>
                                        <h3 className="rm2-master-title">Departments</h3>
                                        <p className="rm2-master-subtitle">Search and select a department to view details.</p>
                                    </div>
                                </div>
                                <div className="rm2-master-controls" style={{ flexWrap: 'wrap', gap: 6 }}>
                                    <select aria-label="Filter departments by status" className="rm2-filter-select" value={deptFilter} onChange={e => { setDeptFilter(e.target.value as any); setDeptPage(1); }}>
                                        <option value="all">Status: All</option>
                                        <option value="active">Active</option>
                                        <option value="inactive">Inactive</option>
                                    </select>
                                    <select aria-label="Filter departments by staffing" className="rm2-filter-select" value={deptStaffFilter} onChange={e => { setDeptStaffFilter(e.target.value as any); setDeptPage(1); }}>
                                        <option value="all">Staffing: All</option>
                                        <option value="with-employees">Has Employees</option>
                                        <option value="unassigned">No Employees</option>
                                    </select>
                                    <select aria-label="Filter departments by head" className="rm2-filter-select" value={deptHeadFilter} onChange={e => { setDeptHeadFilter(e.target.value as any); setDeptPage(1); }}>
                                        <option value="all">Head: All</option>
                                        <option value="has-head">With Dept Head</option>
                                        <option value="no-head">No Dept Head</option>
                                    </select>
                                    <select aria-label="Sort departments" className="rm2-filter-select" value={deptSort} onChange={e => { setDeptSort(e.target.value as any); setDeptPage(1); }}>
                                        <option value="name-asc">Sort: Name (A–Z)</option>
                                        <option value="name-desc">Sort: Name (Z–A)</option>
                                        <option value="employees-desc">Sort: Most Employees</option>
                                        <option value="employees-asc">Sort: Fewest Employees</option>
                                    </select>
                                    {(deptFilter !== 'all' || deptStaffFilter !== 'all' || deptHeadFilter !== 'all' || deptSort !== 'name-asc' || deptSearch) && (
                                        <button
                                            type="button"
                                            className="rm2-filter-select"
                                            style={{ cursor: 'pointer', fontWeight: 600 }}
                                            onClick={() => {
                                                setDeptFilter('all');
                                                setDeptStaffFilter('all');
                                                setDeptHeadFilter('all');
                                                setDeptSort('name-asc');
                                                setDeptSearch('');
                                                setDeptPage(1);
                                            }}
                                        >
                                            Reset
                                        </button>
                                    )}
                                    <button type="button" className="rm2-btn-primary-sm" onClick={openCreateDept}><Plus size={13} /> Add</button>
                                </div>
                            </div>

                            <div className="rm2-master-search">
                                <Search size={14} className="rm2-master-search__icon" />
                                <input type="text" className="rm2-master-search__input" placeholder="Search by name or code..." value={deptSearch} onChange={e => { setDeptSearch(e.target.value); setDeptPage(1); }} />
                            </div>

                            <div className="rm2-master-list">
                                {deptsLoading ? (
                                    <div className="rm2-panel-empty"><Loader2 size={20} className="rm2-spin" /><span>Loading departments...</span></div>
                                ) : pagedDepts.length === 0 ? (
                                    <div className="rm2-panel-empty"><Building2 size={22} /><span>No departments found.</span></div>
                                ) : pagedDepts.map(dept => {
                                    const isActive = dept.status === 'Active' || dept.isActive !== false;
                                    const isSelected = selectedDept?.departmentId === dept.departmentId;
                                    return (
                                        <button type="button" key={dept.departmentId} className={`rm2-master-item${isSelected ? ' rm2-master-item--selected' : ''}`} onClick={() => setSelectedDeptId(dept.departmentId)}>
                                            <div className="rm2-master-item__left">
                                                <div className="rm2-master-item__icon rm2-role-icon--dept"><Building2 size={14} /></div>
                                                <div className="rm2-master-item__text">
                                                    <div className="rm2-master-item__title">{dept.name} {dept.code ? `(${dept.code})` : ''}</div>
                                                    <div className="rm2-master-item__sub">{dept.description || 'No description'}</div>
                                                </div>
                                            </div>
                                            <div className="rm2-master-item__right">
                                                <ActiveStatusBadge isActive={isActive} />
                                                <span className="rm2-count-pill rm2-count-pill--blue">{dept.employeeCount ?? 0} emp</span>
                                                <ChevronRight size={14} color="#94a3b8" />
                                            </div>
                                        </button>
                                    );
                                })}
                            </div>

                            <MasterPager total={filteredDepts.length} page={deptPage} totalPages={deptTotalPages} label="departments" onPageChange={setDeptPage} />
                        </div>

                        <div className="rm2-detail-card">
                            {!selectedDept ? (
                                <div className="rm2-panel-empty"><Building2 size={28} /><span>Select a department to view its structure, positions, and teams.</span></div>
                            ) : (() => {
                                const isActive = selectedDept.status === 'Active' || selectedDept.isActive !== false;
                                const deptPositions = positions.filter(p => p.departmentId === selectedDept.departmentId);
                                const deptTeams = teams.filter(t => t.departmentId === selectedDept.departmentId);
                                return (
                                    <>
                                        <div className="rm2-detail-header">
                                            <div className="rm2-detail-header-top">
                                                <div className="rm2-detail-identity">
                                                    <div className="rm2-detail-icon rm2-role-icon--dept"><Building2 size={19} /></div>
                                                    <div style={{ minWidth: 0 }}>
                                                        <h3 className="rm2-detail-title">{selectedDept.name}</h3>
                                                        <p className="rm2-detail-subtitle">{selectedDept.description || 'No description provided.'}</p>
                                                    </div>
                                                </div>
                                                <ActiveStatusBadge isActive={isActive} />
                                            </div>
                                            <div className="rm2-detail-actions">
                                                {/* Inactive departments can only be reactivated: the API rejects edits, team creation and a second deactivation. */}
                                                {isActive && <button type="button" className="rm2-btn-outline-sm" onClick={() => openCreateTeamForDept(selectedDept)}><Users size={12} /> Create Team</button>}
                                                {isActive && <button type="button" className="rm2-btn-outline-sm" onClick={() => openEditDept(selectedDept)}><Pencil size={12} /> Edit</button>}
                                                <button type="button" className="rm2-btn-outline-sm" onClick={() => confirmToggleDeptStatus(selectedDept)}>
                                                    {isActive ? <ToggleLeft size={12} /> : <ToggleRight size={12} />} {isActive ? 'Deactivate' : 'Activate'}
                                                </button>
                                                {isActive && <button type="button" className="rm2-btn-outline-sm rm2-btn-outline-sm--danger" onClick={() => confirmDeleteDept(selectedDept)} title="Delete department"><Trash2 size={12} /></button>}
                                            </div>
                                        </div>

                                        <div className="rm2-detail-tabs">
                                            <button type="button" className={`rm2-detail-tab${deptDetailTab === 'overview' ? ' rm2-detail-tab--active' : ''}`} onClick={() => setDeptDetailTab('overview')}>
                                                <Info size={13} /> Overview
                                            </button>
                                            <button type="button" className={`rm2-detail-tab${deptDetailTab === 'positions' ? ' rm2-detail-tab--active' : ''}`} onClick={() => setDeptDetailTab('positions')}>
                                                <Briefcase size={13} /> Positions ({deptPositions.length})
                                            </button>
                                            <button type="button" className={`rm2-detail-tab${deptDetailTab === 'teams' ? ' rm2-detail-tab--active' : ''}`} onClick={() => setDeptDetailTab('teams')}>
                                                <Users size={13} /> Teams ({deptTeams.length})
                                            </button>
                                        </div>

                                        {deptDetailTab === 'overview' && (
                                            <div className="rm2-info-grid">
                                                <div className="rm2-info-card">
                                                    <div className="rm2-info-card__icon rm2-stat-icon--blue"><UserCheck size={13} /></div>
                                                    <div className="rm2-info-card__body">
                                                        <div className="rm2-info-card__title">Department Head</div>
                                                        <div className="rm2-info-card__desc">{selectedDept.headEmployeeName || 'Unassigned'}</div>
                                                    </div>
                                                </div>
                                                <div className="rm2-info-card">
                                                    <div className="rm2-info-card__icon rm2-stat-icon--teal"><Key size={13} /></div>
                                                    <div className="rm2-info-card__body">
                                                        <div className="rm2-info-card__title">Department Code</div>
                                                        <div className="rm2-info-card__desc">{selectedDept.code || '—'}</div>
                                                    </div>
                                                </div>
                                                <div className="rm2-info-card">
                                                    <div className="rm2-info-card__icon rm2-stat-icon--purple"><Users size={13} /></div>
                                                    <div className="rm2-info-card__body">
                                                        <div className="rm2-info-card__title">Employees</div>
                                                        <div className="rm2-info-card__desc">{selectedDept.employeeCount ?? 0} assigned</div>
                                                    </div>
                                                </div>
                                                <div className="rm2-info-card">
                                                    <div className="rm2-info-card__icon rm2-stat-icon--amber"><Calendar size={13} /></div>
                                                    <div className="rm2-info-card__body">
                                                        <div className="rm2-info-card__title">Effective Date</div>
                                                        <div className="rm2-info-card__desc">{selectedDept.effectiveDate ? new Date(selectedDept.effectiveDate).toLocaleDateString() : '—'}</div>
                                                    </div>
                                                </div>
                                            </div>
                                        )}

                                        {deptDetailTab === 'positions' && (
                                            deptPositions.length === 0 ? (
                                                <div className="rm2-panel-empty"><Briefcase size={22} /><span>No job positions in this department yet.</span></div>
                                            ) : (
                                                <div className="rm2-info-grid">
                                                    {deptPositions.map(pos => (
                                                        <div key={pos.jobPositionId} className="rm2-info-card">
                                                            <div className="rm2-info-card__icon rm2-stat-icon--purple"><Briefcase size={13} /></div>
                                                            <div className="rm2-info-card__body">
                                                                <div className="rm2-info-card__top">
                                                                    <span className="rm2-info-card__title">{pos.name}</span>
                                                                    <span className="rm2-count-pill">{pos.employeeCount ?? 0} emp</span>
                                                                </div>
                                                                <div className="rm2-info-card__desc">{pos.positionLevel} · {pos.employmentType}</div>
                                                            </div>
                                                        </div>
                                                    ))}
                                                </div>
                                            )
                                        )}

                                        {deptDetailTab === 'teams' && (
                                            deptTeams.length === 0 ? (
                                                <div className="rm2-panel-empty"><Users size={22} /><span>No teams in this department yet.</span></div>
                                            ) : (
                                                <div className="rm2-info-grid">
                                                    {deptTeams.map(t => (
                                                        <div key={t.id} className="rm2-info-card">
                                                            <div className="rm2-info-card__icon rm2-stat-icon--teal"><Users size={13} /></div>
                                                            <div className="rm2-info-card__body">
                                                                <div className="rm2-info-card__top">
                                                                    <span className="rm2-info-card__title">{t.name}</span>
                                                                    <span className="rm2-count-pill rm2-count-pill--teal">{t.memberCount} members</span>
                                                                </div>
                                                                <div className="rm2-info-card__desc">Lead: {t.teamLeaderName || 'Unassigned'}</div>
                                                            </div>
                                                        </div>
                                                    ))}
                                                </div>
                                            )
                                        )}

                                        <div className="rm2-summary-banner">
                                            <div className="rm2-summary-banner__left">
                                                <div className="rm2-summary-banner__icon"><Building2 size={16} /></div>
                                                <div>
                                                    <h4 className="rm2-summary-banner__title">Department Summary</h4>
                                                    <p className="rm2-summary-banner__text">
                                                        {selectedDept.name} currently has {selectedDept.employeeCount ?? 0} employees across {deptPositions.length} positions and {deptTeams.length} teams.
                                                    </p>
                                                </div>
                                            </div>
                                        </div>
                                    </>
                                );
                            })()}
                        </div>
                    </div>
                </>
            )}

            {/* ─────────────────────────────── TEAMS TAB ─────────────────────── */}
            {subTab === 'teams' && (
                <>
                    <div className="rm2-stats-grid">
                        <StatusCard icon={<Users size={18} />} label="Total Teams" value={teams.length} subtext="Across all departments" variant="teal" />
                        <StatusCard icon={<CheckCircle2 size={18} />} label="Active Teams" value={teams.filter(t => t.isActive).length} subtext="Currently operational" variant="success" />
                        <StatusCard icon={<XCircle size={18} />} label="Inactive Teams" value={teams.filter(t => !t.isActive).length} subtext="Deactivated teams" variant="warning" />
                        <StatusCard icon={<UserCheck size={18} />} label="Total Members" value={teams.reduce((acc, t) => acc + (t.memberCount ?? t.members?.length ?? 0), 0)} subtext="Employees assigned to teams" variant="info" />
                    </div>

                    <div className="rm2-split-layout">
                        <div className="rm2-master-card">
                            <div className="rm2-master-header">
                                <div className="rm2-master-title-wrap">
                                    <div className="rm2-master-title-icon"><Users size={15} /></div>
                                    <div>
                                        <h3 className="rm2-master-title">Teams</h3>
                                        <p className="rm2-master-subtitle">Search and select a team to view members.</p>
                                    </div>
                                </div>
                                <div className="rm2-master-controls">
                                    <select className="rm2-filter-select" value={teamDeptFilter} onChange={e => { setTeamDeptFilter(e.target.value); setTeamPage(1); }}>
                                        <option value="">All Depts ({filterHierarchyDepartments(departments).length})</option>
                                        {filterHierarchyDepartments(departments).map(d => (
                                            <option key={d.departmentId} value={d.departmentId}>{d.name}</option>
                                        ))}
                                    </select>
                                    <button type="button" className="rm2-btn-primary-sm" onClick={openCreateTeam}><Plus size={13} /> Add</button>
                                </div>
                            </div>

                            <div className="rm2-master-search">
                                <Search size={14} className="rm2-master-search__icon" />
                                <input type="text" className="rm2-master-search__input" placeholder="Search by team name or department..." value={teamSearch} onChange={e => { setTeamSearch(e.target.value); setTeamPage(1); }} />
                            </div>

                            <div className="rm2-master-list">
                                {teamsLoading ? (
                                    <div className="rm2-panel-empty"><Loader2 size={20} className="rm2-spin" /><span>Loading teams...</span></div>
                                ) : pagedTeams.length === 0 ? (
                                    <div className="rm2-panel-empty"><Users size={22} /><span>No teams found.</span></div>
                                ) : pagedTeams.map(team => {
                                    const isSelected = selectedTeam?.id === team.id;
                                    return (
                                        <button type="button" key={team.id} className={`rm2-master-item${isSelected ? ' rm2-master-item--selected' : ''}`} onClick={() => setSelectedTeamId(team.id)}>
                                            <div className="rm2-master-item__left">
                                                <div className="rm2-master-item__icon rm2-role-icon--team"><Users size={14} /></div>
                                                <div className="rm2-master-item__text">
                                                    <div className="rm2-master-item__title">{team.name}</div>
                                                    <div className="rm2-master-item__sub">{team.departmentName || 'Unassigned'} · Lead: {team.teamLeaderName || 'None'}</div>
                                                </div>
                                            </div>
                                            <div className="rm2-master-item__right">
                                                <ActiveStatusBadge isActive={team.isActive} />
                                                <span className="rm2-count-pill rm2-count-pill--teal">{team.memberCount ?? team.members?.length ?? 0} members</span>
                                                <ChevronRight size={14} color="#94a3b8" />
                                            </div>
                                        </button>
                                    );
                                })}
                            </div>

                            <MasterPager total={filteredTeams.length} page={teamPage} totalPages={teamTotalPages} label="teams" onPageChange={setTeamPage} />
                        </div>

                        <div className="rm2-detail-card">
                            {!selectedTeam ? (
                                <div className="rm2-panel-empty"><Users size={28} /><span>Select a team to inspect its leader and members.</span></div>
                            ) : (
                                <>
                                    <div className="rm2-detail-header">
                                        <div className="rm2-detail-header-top">
                                            <div className="rm2-detail-identity">
                                                <div className="rm2-detail-icon rm2-role-icon--team"><Users size={19} /></div>
                                                <div style={{ minWidth: 0 }}>
                                                    <h3 className="rm2-detail-title">{selectedTeam.name}</h3>
                                                    <p className="rm2-detail-subtitle">{selectedTeam.description || 'No description provided.'}</p>
                                                </div>
                                            </div>
                                            <ActiveStatusBadge isActive={selectedTeam.isActive} />
                                        </div>
                                        <div className="rm2-detail-actions">
                                            <button type="button" className="rm2-btn-outline-sm" onClick={() => setViewingTeam(selectedTeam)}><Eye size={12} /> View</button>
                                            <button type="button" className="rm2-btn-outline-sm" onClick={() => openEditTeam(selectedTeam)}><Pencil size={12} /> Edit</button>
                                            <button type="button" className="rm2-btn-outline-sm" onClick={() => confirmToggleTeamStatus(selectedTeam)}>
                                                {selectedTeam.isActive ? <ToggleLeft size={12} /> : <ToggleRight size={12} />} {selectedTeam.isActive ? 'Deactivate' : 'Activate'}
                                            </button>
                                            <button type="button" className="rm2-btn-outline-sm rm2-btn-outline-sm--danger" onClick={() => confirmDeleteTeam(selectedTeam)} title="Delete team"><Trash2 size={12} /></button>
                                        </div>
                                    </div>

                                    <div className="rm2-detail-tabs">
                                        <span className="rm2-detail-tab rm2-detail-tab--active">
                                            <Users size={13} /> Members ({selectedTeam.members?.length ?? 0})
                                        </span>
                                    </div>

                                    {(selectedTeam.members?.length ?? 0) === 0 ? (
                                        <div className="rm2-panel-empty"><Users size={22} /><span>No members assigned to this team.</span></div>
                                    ) : (
                                        <div className="rm2-info-grid">
                                            {selectedTeam.members.map(m => (
                                                <div key={m.userId} className="rm2-info-card">
                                                    <div className="rm2-info-card__icon rm2-stat-icon--teal"><UserCheck size={13} /></div>
                                                    <div className="rm2-info-card__body">
                                                        <div className="rm2-info-card__top">
                                                            <span className="rm2-info-card__title">{m.fullName}</span>
                                                            {m.isLeader && <span className="rm2-count-pill rm2-count-pill--blue">Lead</span>}
                                                        </div>
                                                        <div className="rm2-info-card__desc">{m.role || 'Member'} {m.employeeNumber ? `· ${m.employeeNumber}` : ''}</div>
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    )}

                                    <div className="rm2-summary-banner">
                                        <div className="rm2-summary-banner__left">
                                            <div className="rm2-summary-banner__icon"><Users size={16} /></div>
                                            <div>
                                                <h4 className="rm2-summary-banner__title">Team Summary</h4>
                                                <p className="rm2-summary-banner__text">
                                                    {selectedTeam.name} belongs to {selectedTeam.departmentName || 'General Operations'} with {selectedTeam.memberCount ?? selectedTeam.members?.length ?? 0} assigned members.
                                                </p>
                                            </div>
                                        </div>
                                    </div>
                                </>
                            )}
                        </div>
                    </div>
                </>
            )}

            {/* ─────────────────────────── JOB POSITIONS TAB ────────────────── */}
            {subTab === 'positions' && (
                <>
                    <div className="rm2-stats-grid">
                        <StatusCard icon={<Briefcase size={18} />} label="Total Positions" value={positions.length} subtext="Across all departments" variant="teal" />
                        <StatusCard icon={<CheckCircle2 size={18} />} label="Active Positions" value={activePositions} subtext="Currently operational" variant="success" />
                        <StatusCard icon={<XCircle size={18} />} label="Inactive Positions" value={positions.length - activePositions} subtext="Deactivated positions" variant="warning" />
                        <StatusCard icon={<Building2 size={18} />} label="Departments" value={departments.length} subtext="Available departments" variant="info" />
                    </div>

                    <div className="rm2-split-layout">
                        <div className="rm2-master-card">
                            <div className="rm2-master-header">
                                <div className="rm2-master-title-wrap">
                                    <div className="rm2-master-title-icon"><Briefcase size={15} /></div>
                                    <div>
                                        <h3 className="rm2-master-title">Job Positions</h3>
                                        <p className="rm2-master-subtitle">Search and select a position to view details.</p>
                                    </div>
                                </div>
                                <div className="rm2-master-controls">
                                    <select aria-label="Filter positions by status" className="rm2-filter-select" value={posFilter} onChange={e => { setPosFilter(e.target.value as any); setPosPage(1); }}>
                                        <option value="all">Filter: All ({positions.length})</option>
                                        <option value="active">Active ({activePositions})</option>
                                        <option value="inactive">Deactivated ({positions.length - activePositions})</option>
                                    </select>
                                    <button
                                        type="button"
                                        className={posFilter === 'inactive' ? 'rm2-btn-primary-sm' : 'rm2-btn-ghost-sm'}
                                        onClick={() => {
                                            setPosFilter(prev => prev === 'inactive' ? 'active' : 'inactive');
                                            setPosPage(1);
                                        }}
                                        aria-pressed={posFilter === 'inactive'}
                                        data-testid="rm-positions-show-deactivated-btn"
                                        title="Switch between active and deactivated job positions"
                                    >
                                        {posFilter === 'inactive' ? <CheckCircle2 size={13} /> : <XCircle size={13} />}
                                        <span>{posFilter === 'inactive' ? `Show Active (${activePositions})` : `Show Deactivated (${positions.length - activePositions})`}</span>
                                    </button>
                                    <button type="button" className="rm2-btn-primary-sm" onClick={openCreatePos}><Plus size={13} /> Add</button>
                                </div>
                            </div>

                            <div className="rm2-master-search">
                                <Search size={14} className="rm2-master-search__icon" />
                                <input type="text" className="rm2-master-search__input" placeholder="Search by name, code, or department..." value={posSearch} onChange={e => { setPosSearch(e.target.value); setPosPage(1); }} />
                            </div>

                            <div className="rm2-master-list">
                                {posLoading ? (
                                    <div className="rm2-panel-empty"><Loader2 size={20} className="rm2-spin" /><span>Loading positions...</span></div>
                                ) : pagedPos.length === 0 ? (
                                    <div className="rm2-panel-empty"><Briefcase size={22} /><span>No positions found.</span></div>
                                ) : pagedPos.map(pos => {
                                    const isActive = pos.status === 'Active' || pos.isActive !== false;
                                    const isSelected = selectedPos?.jobPositionId === pos.jobPositionId;
                                    return (
                                        <button type="button" key={pos.jobPositionId} className={`rm2-master-item${isSelected ? ' rm2-master-item--selected' : ''}`} onClick={() => setSelectedPosId(pos.jobPositionId)}>
                                            <div className="rm2-master-item__left">
                                                <div className="rm2-master-item__icon rm2-role-icon--pos"><Briefcase size={14} /></div>
                                                <div className="rm2-master-item__text">
                                                    <div className="rm2-master-item__title">{pos.name} {pos.code ? `(${pos.code})` : ''}</div>
                                                    <div className="rm2-master-item__sub">{pos.departmentName} · {pos.positionLevel || 'Staff'}</div>
                                                </div>
                                            </div>
                                            <div className="rm2-master-item__right">
                                                <ActiveStatusBadge isActive={isActive} />
                                                <span className="rm2-count-pill rm2-count-pill--purple">{pos.employeeCount ?? 0} emp</span>
                                                <ChevronRight size={14} color="#94a3b8" />
                                            </div>
                                        </button>
                                    );
                                })}
                            </div>

                            <MasterPager total={filteredPos.length} page={posPage} totalPages={posTotalPages} label="positions" onPageChange={setPosPage} />
                        </div>

                        <div className="rm2-detail-card">
                            {!selectedPos ? (
                                <div className="rm2-panel-empty"><Briefcase size={28} /><span>Select a job position to view its attributes and reporting line.</span></div>
                            ) : (() => {
                                const isActive = selectedPos.status === 'Active' || selectedPos.isActive !== false;
                                const directReports = positions.filter(p => p.reportsToId === selectedPos.jobPositionId);
                                return (
                                    <>
                                        <div className="rm2-detail-header">
                                            <div className="rm2-detail-header-top">
                                                <div className="rm2-detail-identity">
                                                    <div className="rm2-detail-icon rm2-role-icon--pos"><Briefcase size={19} /></div>
                                                    <div style={{ minWidth: 0 }}>
                                                        <h3 className="rm2-detail-title">{selectedPos.name}</h3>
                                                        <p className="rm2-detail-subtitle">{selectedPos.description || 'No description provided.'}</p>
                                                    </div>
                                                </div>
                                                <ActiveStatusBadge isActive={isActive} />
                                            </div>
                                            <div className="rm2-detail-actions">
                                                {isActive && <button type="button" className="rm2-btn-outline-sm" onClick={() => openEditPos(selectedPos)}><Pencil size={12} /> Edit</button>}
                                                <button type="button" className="rm2-btn-outline-sm" onClick={() => confirmTogglePosStatus(selectedPos)}>
                                                    {isActive ? <ToggleLeft size={12} /> : <ToggleRight size={12} />} {isActive ? 'Deactivate' : 'Activate'}
                                                </button>
                                                {isActive && <button type="button" className="rm2-btn-outline-sm rm2-btn-outline-sm--danger" onClick={() => confirmDeletePos(selectedPos)} title="Delete position"><Trash2 size={12} /></button>}
                                            </div>
                                        </div>

                                        <div className="rm2-detail-tabs">
                                            <button type="button" className={`rm2-detail-tab${posDetailTab === 'details' ? ' rm2-detail-tab--active' : ''}`} onClick={() => setPosDetailTab('details')}>
                                                <Info size={13} /> Details
                                            </button>
                                            <button type="button" className={`rm2-detail-tab${posDetailTab === 'hierarchy' ? ' rm2-detail-tab--active' : ''}`} onClick={() => setPosDetailTab('hierarchy')}>
                                                <Layers size={13} /> Hierarchy ({directReports.length})
                                            </button>
                                        </div>

                                        {posDetailTab === 'details' && (
                                            <div className="rm2-info-grid">
                                                <div className="rm2-info-card">
                                                    <div className="rm2-info-card__icon rm2-stat-icon--blue"><Building2 size={13} /></div>
                                                    <div className="rm2-info-card__body">
                                                        <div className="rm2-info-card__title">Department</div>
                                                        <div className="rm2-info-card__desc">{selectedPos.departmentName || '—'}</div>
                                                    </div>
                                                </div>
                                                <div className="rm2-info-card">
                                                    <div className="rm2-info-card__icon rm2-stat-icon--teal"><Briefcase size={13} /></div>
                                                    <div className="rm2-info-card__body">
                                                        <div className="rm2-info-card__title">Employment & Level</div>
                                                        <div className="rm2-info-card__desc">{selectedPos.employmentType || 'Regular'} · {selectedPos.positionLevel || 'Staff'}</div>
                                                    </div>
                                                </div>
                                                <div className="rm2-info-card">
                                                    <div className="rm2-info-card__icon rm2-stat-icon--purple"><UserCheck size={13} /></div>
                                                    <div className="rm2-info-card__body">
                                                        <div className="rm2-info-card__title">Reports To</div>
                                                        <div className="rm2-info-card__desc">{selectedPos.reportsToName || 'Top-level position'}</div>
                                                    </div>
                                                </div>
                                                <div className="rm2-info-card">
                                                    <div className="rm2-info-card__icon rm2-stat-icon--amber"><Calendar size={13} /></div>
                                                    <div className="rm2-info-card__body">
                                                        <div className="rm2-info-card__title">Effective Date</div>
                                                        <div className="rm2-info-card__desc">{selectedPos.effectiveDate ? new Date(selectedPos.effectiveDate).toLocaleDateString() : '—'}</div>
                                                    </div>
                                                </div>
                                            </div>
                                        )}

                                        {posDetailTab === 'hierarchy' && (
                                            directReports.length === 0 ? (
                                                <div className="rm2-panel-empty"><Layers size={22} /><span>No positions directly report to {selectedPos.name}.</span></div>
                                            ) : (
                                                <div className="rm2-info-grid">
                                                    {directReports.map(rep => (
                                                        <div key={rep.jobPositionId} className="rm2-info-card">
                                                            <div className="rm2-info-card__icon rm2-stat-icon--purple"><Briefcase size={13} /></div>
                                                            <div className="rm2-info-card__body">
                                                                <div className="rm2-info-card__top">
                                                                    <span className="rm2-info-card__title">{rep.name}</span>
                                                                    <span className="rm2-count-pill">{rep.employeeCount ?? 0} emp</span>
                                                                </div>
                                                                <div className="rm2-info-card__desc">{rep.departmentName} · {rep.positionLevel}</div>
                                                            </div>
                                                        </div>
                                                    ))}
                                                </div>
                                            )
                                        )}

                                        <div className="rm2-summary-banner">
                                            <div className="rm2-summary-banner__left">
                                                <div className="rm2-summary-banner__icon"><Briefcase size={16} /></div>
                                                <div>
                                                    <h4 className="rm2-summary-banner__title">Position Summary</h4>
                                                    <p className="rm2-summary-banner__text">
                                                        {selectedPos.name} ({selectedPos.code || 'No code'}) has {selectedPos.employeeCount ?? 0} assigned employees in {selectedPos.departmentName}.
                                                    </p>
                                                </div>
                                            </div>
                                        </div>
                                    </>
                                );
                            })()}
                        </div>
                    </div>
                </>
            )}

            {/* ─── VIEW ROLE MODAL (read-only) ─────────────────────────────── */}
            <FormModal isOpen={!!editingRole} onClose={closeViewRole}
                title={editingRole ? `Role: ${editingRole.name}` : ''}
                subtitle={editingRole?.description || 'No description'}
                size="lg"
                infoCard={editingRole ? {
                    avatarText: editingRole.name.slice(0, 2).toUpperCase(),
                    title: editingRole.name,
                    subtitle: editingRole.description || 'No description provided',
                    badgeText: editingRole.isSystemDefined ? 'System' : 'Custom',
                    badgeStatus: editingRole.isSystemDefined ? 'System' : 'Custom',
                } : undefined}>
                {editingRole && (() => {
                    const groupedPerms = groupPermissions(editingRole.permissions.map((p, i) => ({
                        permissionId: String(i),
                        name: p,
                    })));
                    const categoryEntries = Object.entries(groupedPerms);
                    const totalPerms = editingRole.permissions.length;
                    const totalCategories = categoryEntries.length;
                    return (
                        <div className="rm2-form-body">
                            {/* ── Summary Stats ── */}
                            <div className="rm2-role-view-stats">
                                <div className="rm2-role-view-stat">
                                    <div className="rm2-role-view-stat-icon" style={{ background: 'rgba(0, 169, 157, 0.1)', color: 'var(--primary)' }}>
                                        <Key size={16} />
                                    </div>
                                    <div className="rm2-role-view-stat-body">
                                        <span className="rm2-role-view-stat-value">{totalPerms}</span>
                                        <span className="rm2-role-view-stat-label">Total Permissions</span>
                                    </div>
                                </div>
                                <div className="rm2-role-view-stat">
                                    <div className="rm2-role-view-stat-icon" style={{ background: 'rgba(67, 24, 255, 0.1)', color: '#4318FF' }}>
                                        <Settings size={16} />
                                    </div>
                                    <div className="rm2-role-view-stat-body">
                                        <span className="rm2-role-view-stat-value">{totalCategories}</span>
                                        <span className="rm2-role-view-stat-label">Categories</span>
                                    </div>
                                </div>
                                <div className="rm2-role-view-stat">
                                    <div className="rm2-role-view-stat-icon" style={{ background: editingRole.isSystemDefined ? 'rgba(27, 37, 75, 0.1)' : 'rgba(245, 158, 11, 0.1)', color: editingRole.isSystemDefined ? 'var(--primary-dark)' : '#f59e0b' }}>
                                        {editingRole.isSystemDefined ? <Lock size={16} /> : <Shield size={16} />}
                                    </div>
                                    <div className="rm2-role-view-stat-body">
                                        <span className="rm2-role-view-stat-value">{editingRole.isSystemDefined ? 'System' : 'Custom'}</span>
                                        <span className="rm2-role-view-stat-label">Role Type</span>
                                    </div>
                                </div>
                            </div>

                            {/* ── Access by Category ── */}
                            <div className="rm2-field">
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
                                    <label className="rm2-form-label" style={{ margin: 0 }}>Access by Category</label>
                                    <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                                        {totalPerms} permission{totalPerms !== 1 ? 's' : ''} across {totalCategories} {totalCategories === 1 ? 'category' : 'categories'}
                                    </span>
                                </div>

                                {totalPerms === 0 ? (
                                    <div className="rm2-overview-empty" style={{ background: 'var(--bg-input)', borderRadius: 10, border: '1px dashed var(--border)' }}>
                                        <Lock size={28} />
                                        <p>No permissions assigned</p>
                                        <span className="rm2-overview-empty__hint">This role currently has no access privileges.</span>
                                    </div>
                                ) : (
                                    <div className="rm2-role-view-categories">
                                        {categoryEntries.map(([cat, perms]) => {
                                            const isAll = perms.length === totalPerms;
                                            return (
                                                <div key={cat} className="rm2-role-view-category">
                                                    <div className="rm2-role-view-category-header">
                                                        <div className="rm2-role-view-category-title">
                                                            <Shield size={13} />
                                                            <span>{formatCategory(cat)}</span>
                                                            <span className="rm2-role-view-category-count">{perms.length}</span>
                                                        </div>
                                                        {isAll && (
                                                            <span className="rm2-role-view-full-access">Full Access</span>
                                                        )}
                                                    </div>
                                                    <div className="rm2-role-view-perm-list">
                                                        {perms.map(perm => (
                                                            <div key={perm.permissionId} className="rm2-role-view-perm" title={perm.description}>
                                                                <CheckCircle2 size={13} className="rm2-role-view-perm-icon" />
                                                                <div className="rm2-role-view-perm-body">
                                                                    <span className="rm2-role-view-perm-name">{getFriendlyName(perm.name)}</span>
                                                                    {perm.description && perm.description !== perm.name && (
                                                                        <span className="rm2-role-view-perm-desc">{perm.description}</span>
                                                                    )}
                                                                </div>
                                                            </div>
                                                        ))}
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>
                        </div>
                    );
                })()}
            </FormModal>

            {/* ─── CREATE DEPT MODAL ───────────────────────────────────────── */}
            <FormModal
                isOpen={isCreateDeptOpen}
                onClose={() => { setDeptDirty(false); setIsCreateDeptOpen(false); }}
                title="Add Department"
                subtitle="Create a new department in the organization."
                onSubmit={handleCreateDept}
                submitLabel="Create Department"
                isSubmitting={actionLoading}
                apiError={deptFormErrors.api}
                size="lg"
                confirmOnCancel={true}
                dirty={deptDirty}
            >
                {renderDeptFormBody()}
            </FormModal>

            {/* ─── EDIT DEPT MODAL ─────────────────────────────────────────── */}
            <FormModal
                isOpen={!!editingDept}
                onClose={() => { setDeptDirty(false); setEditingDept(null); }}
                title={editingDept ? `Edit: ${editingDept.name}` : ''}
                subtitle="Update department information."
                onSubmit={handleEditDept}
                submitLabel="Save Changes"
                isSubmitting={actionLoading}
                apiError={deptFormErrors.api}
                size="lg"
                confirmOnCancel={true}
                dirty={deptDirty}
            >
                {editingDept && renderDeptFormBody()}
            </FormModal>

            {/* ─── CREATE POSITION MODAL ───────────────────────────────────── */}
            <FormModal
                isOpen={isCreatePosOpen}
                onClose={() => { setPosDirty(false); setIsCreatePosOpen(false); }}
                title="Add Job Position"
                subtitle="Create a new position and associate it with a department."
                onSubmit={handleCreatePos}
                submitLabel="Create Position"
                isSubmitting={actionLoading}
                apiError={posFormErrors.api}
                size="lg"
                confirmOnCancel={true}
                dirty={posDirty}
            >
                {renderPosFormBody()}
            </FormModal>

            {/* ─── EDIT POSITION MODAL ─────────────────────────────────────── */}
            <FormModal
                isOpen={!!editingPos}
                onClose={() => { setPosDirty(false); setEditingPos(null); }}
                title={editingPos ? `Edit: ${editingPos.name}` : ''}
                subtitle="Update position information."
                onSubmit={handleEditPos}
                submitLabel="Save Changes"
                isSubmitting={actionLoading}
                apiError={posFormErrors.api}
                size="lg"
                confirmOnCancel={true}
                dirty={posDirty}
            >
                {editingPos && renderPosFormBody()}
            </FormModal>

            {/* ─── CREATE / EDIT TEAM MODAL ─────────────────────────────────── */}
            <FormModal
                isOpen={isCreateTeamOpen}
                onClose={() => { setTeamDirty(false); setIsCreateTeamOpen(false); setEditingTeam(null); }}
                title={editingTeam ? `Edit Team: ${editingTeam.name}` : "Create Team"}
                subtitle={editingTeam ? "Update team information and members." : "Create a new team under a specific department and assign members."}
                onSubmit={handleSaveTeam}
                submitLabel={editingTeam ? "Save Changes" : "Create Team"}
                isSubmitting={actionLoading}
                apiError={teamFormErrors.api}
                size="xl"
                confirmOnCancel={true}
                dirty={teamDirty}
            >
                {renderTeamFormBody()}
            </FormModal>

            {/* ─── VIEW TEAM MODAL (read-only) ─────────────────────────────── */}
            <FormModal
                isOpen={!!viewingTeam}
                onClose={() => setViewingTeam(null)}
                title={viewingTeam ? `Team: ${viewingTeam.name}` : ''}
                subtitle={viewingTeam?.description || 'Team overview and members'}
                size="lg"
                infoCard={viewingTeam ? {
                    avatarText: viewingTeam.name.slice(0, 2).toUpperCase(),
                    title: viewingTeam.name,
                    subtitle: viewingTeam.description || 'No description provided',
                    badgeText: viewingTeam.isActive ? 'Active' : 'Inactive',
                    badgeStatus: viewingTeam.isActive ? 'Active' : 'Inactive',
                } : undefined}
            >
                {viewingTeam && (
                    <div className="rm2-form-body">
                        {/* Summary Stats */}
                        <div className="rm2-role-view-stats">
                            <div className="rm2-role-view-stat">
                                <div className="rm2-role-view-stat-icon" style={{ background: 'rgba(0, 169, 157, 0.1)', color: 'var(--primary)' }}>
                                    <Building2 size={16} />
                                </div>
                                <div className="rm2-role-view-stat-body">
                                    <span className="rm2-role-view-stat-value">{viewingTeam.departmentName || '—'}</span>
                                    <span className="rm2-role-view-stat-label">Department</span>
                                </div>
                            </div>
                            {viewingTeam.teamLeaderName && (
                                <div className="rm2-role-view-stat">
                                    <div className="rm2-role-view-stat-icon" style={{ background: 'rgba(0, 169, 157, 0.1)', color: 'var(--primary)' }}>
                                        <Award size={16} />
                                    </div>
                                    <div className="rm2-role-view-stat-body">
                                        <span className="rm2-role-view-stat-value">{viewingTeam.teamLeaderName}</span>
                                        <span className="rm2-role-view-stat-label">Team Leader</span>
                                    </div>
                                </div>
                            )}
                            <div className="rm2-role-view-stat">
                                <div className="rm2-role-view-stat-icon" style={{ background: 'rgba(67, 24, 255, 0.1)', color: '#4318FF' }}>
                                    <Users size={16} />
                                </div>
                                <div className="rm2-role-view-stat-body">
                                    <span className="rm2-role-view-stat-value">{viewingTeam.members?.length ?? 0}</span>
                                    <span className="rm2-role-view-stat-label">Assigned Members</span>
                                </div>
                            </div>
                            <div className="rm2-role-view-stat">
                                <div className="rm2-role-view-stat-icon" style={{ background: viewingTeam.isActive ? 'rgba(1, 181, 116, 0.1)' : 'rgba(227, 26, 26, 0.1)', color: viewingTeam.isActive ? '#01B574' : '#E31A1A' }}>
                                    {viewingTeam.isActive ? <CheckCircle2 size={16} /> : <XCircle size={16} />}
                                </div>
                                <div className="rm2-role-view-stat-body">
                                    <span className="rm2-role-view-stat-value">{viewingTeam.isActive ? 'Active' : 'Inactive'}</span>
                                    <span className="rm2-role-view-stat-label">Status</span>
                                </div>
                            </div>
                        </div>

                        {/* Members List */}
                        <div className="rm2-field">
                            <label className="rm2-form-label" style={{ marginBottom: 10 }}>Team Members ({viewingTeam.members?.length ?? 0})</label>
                            {(!viewingTeam.members || viewingTeam.members.length === 0) ? (
                                <div className="rm2-overview-empty" style={{ background: 'var(--bg-input)', borderRadius: 10, border: '1px dashed var(--border)' }}>
                                    <Users size={28} />
                                    <p>No members assigned to this team</p>
                                </div>
                            ) : (
                                <div className="rm2-team-members-list" style={{ maxHeight: 300 }}>
                                    {viewingTeam.members.map(member => {
                                        const initials = member.fullName.split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase();
                                        const isLeader = member.isLeader || (viewingTeam.teamLeaderId && member.userId === viewingTeam.teamLeaderId);
                                        return (
                                            <div key={member.userId} className="rm2-member-row" style={{ cursor: 'default' }}>
                                                <div className="rm2-member-avatar">{initials}</div>
                                                <div className="rm2-member-info">
                                                    <div className="rm2-member-name">
                                                        <span>{member.fullName}</span>
                                                        {member.employeeNumber && <span className="rm2-member-empnum">#{member.employeeNumber}</span>}
                                                        {isLeader && (
                                                            <span className="rm2-status-pill rm2-status-pill--active" style={{ fontSize: 10, padding: '2px 6px', marginLeft: 6 }}>
                                                                Leader
                                                            </span>
                                                        )}
                                                    </div>
                                                    <div className="rm2-member-sub">
                                                        {member.role || member.department || 'Team Member'}
                                                    </div>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    </div>
                )}
            </FormModal>

            {/* ─────────────────────── CLIENT ACCOUNTS TAB (FR-011) ─────────── */}
            {subTab === 'client-accounts' && (
                <>
                    <div className="rm2-stats-grid">
                        <StatusCard icon={<Building2 size={18} />} label="Total Clients" value={clientAccounts.length} subtext="Registered client accounts" variant="teal" />
                        <StatusCard icon={<CheckCircle2 size={18} />} label="Active" value={clientAccounts.filter(c => c.isActive).length} subtext="Currently active" variant="success" />
                        <StatusCard icon={<XCircle size={18} />} label="Inactive" value={clientAccounts.filter(c => !c.isActive).length} subtext="Deactivated" variant="warning" />
                        <StatusCard icon={<Users size={18} />} label="Coordinators" value={coordinators.length} subtext="Available to assign" variant="info" />
                    </div>

                    <div className="rm2-split-layout">
                        <div className="rm2-master-card">
                            <div className="rm2-master-header">
                                <div className="rm2-master-title-wrap">
                                    <div className="rm2-master-title-icon"><Building2 size={15} /></div>
                                    <div>
                                        <h3 className="rm2-master-title">Client Accounts</h3>
                                        <p className="rm2-master-subtitle">Search and select a client to view coordinators.</p>
                                    </div>
                                </div>
                                <div className="rm2-master-controls">
                                    <select className="rm2-filter-select" value={caFilter} onChange={e => { setCaFilter(e.target.value as any); setCaPage(1); }}>
                                        <option value="all">Filter: All</option>
                                        <option value="active">Active</option>
                                        <option value="inactive">Inactive</option>
                                    </select>
                                    <button type="button" className="rm2-btn-primary-sm" onClick={() => { setEditingCa(null); setCaForm({ name: '', code: '', description: '' }); setCaErrors({}); setCaFormOpen(true); }}>
                                        <Plus size={13} /> Add
                                    </button>
                                </div>
                            </div>

                            <div className="rm2-master-search">
                                <Search size={14} className="rm2-master-search__icon" />
                                <input type="text" className="rm2-master-search__input" placeholder="Search by client name or code..." value={caSearch} onChange={e => { setCaSearch(e.target.value); setCaPage(1); }} />
                            </div>

                            <div className="rm2-master-list">
                                {caLoading ? (
                                    <div className="rm2-panel-empty"><Loader2 size={20} className="rm2-spin" /><span>Loading client accounts...</span></div>
                                ) : pagedClientAccounts.length === 0 ? (
                                    <div className="rm2-panel-empty"><Building2 size={22} /><span>No client accounts found.</span></div>
                                ) : pagedClientAccounts.map(ca => {
                                    const isSelected = selectedCa?.id === ca.id;
                                    const coordCount = ca.assignedCoordinators?.length ?? 0;
                                    return (
                                        <button type="button" key={ca.id} className={`rm2-master-item${isSelected ? ' rm2-master-item--selected' : ''}`} onClick={() => setSelectedCaId(ca.id)}>
                                            <div className="rm2-master-item__left">
                                                <div className="rm2-master-item__icon rm2-role-icon--dept"><Building2 size={14} /></div>
                                                <div className="rm2-master-item__text">
                                                    <div className="rm2-master-item__title">{ca.name} {ca.code ? `(${ca.code})` : ''}</div>
                                                    <div className="rm2-master-item__sub">{ca.description || 'No description'}</div>
                                                </div>
                                            </div>
                                            <div className="rm2-master-item__right">
                                                <ActiveStatusBadge isActive={ca.isActive} />
                                                <span className="rm2-count-pill rm2-count-pill--purple">{coordCount} coord</span>
                                                <ChevronRight size={14} color="#94a3b8" />
                                            </div>
                                        </button>
                                    );
                                })}
                            </div>

                            <MasterPager total={filteredClientAccounts.length} page={caPage} totalPages={caTotalPages} label="clients" onPageChange={setCaPage} />
                        </div>

                        <div className="rm2-detail-card">
                            {!selectedCa ? (
                                <div className="rm2-panel-empty"><Building2 size={28} /><span>Select a client account to view its assigned coordinators.</span></div>
                            ) : (
                                <>
                                    <div className="rm2-detail-header">
                                        <div className="rm2-detail-header-top">
                                            <div className="rm2-detail-identity">
                                                <div className="rm2-detail-icon rm2-role-icon--dept"><Building2 size={19} /></div>
                                                <div style={{ minWidth: 0 }}>
                                                    <h3 className="rm2-detail-title">{selectedCa.name}</h3>
                                                    <p className="rm2-detail-subtitle">{selectedCa.description || 'No description provided.'}</p>
                                                </div>
                                            </div>
                                            <ActiveStatusBadge isActive={selectedCa.isActive} />
                                        </div>
                                        <div className="rm2-detail-actions">
                                            <button type="button" className="rm2-btn-outline-sm" onClick={() => { setEditingCa(selectedCa); setCaForm({ name: selectedCa.name, code: selectedCa.code, description: selectedCa.description }); setCaErrors({}); setCaFormOpen(true); }}>
                                                <Pencil size={12} /> Edit
                                            </button>
                                            <button type="button" className="rm2-btn-outline-sm" onClick={() => setConfirmModal({
                                                isOpen: true,
                                                variant: selectedCa.isActive ? 'warning' : 'success',
                                                title: `${selectedCa.isActive ? 'Deactivate' : 'Activate'} Client Account?`,
                                                description: <>Are you sure you want to <strong>{selectedCa.isActive ? 'deactivate' : 'activate'}</strong> the client account <strong>{selectedCa.name}</strong>?</>,
                                                notice: selectedCa.isActive ? 'Deactivated client accounts will not appear in coordinator assignment lists.' : undefined,
                                                confirmLabel: selectedCa.isActive ? 'Deactivate' : 'Activate',
                                                onConfirm: async () => {
                                                    try {
                                                        await api.patch(`/api/client-accounts/${selectedCa.id}/${selectedCa.isActive ? 'deactivate' : 'activate'}`);
                                                        toastSuccess(`Client account ${selectedCa.isActive ? 'deactivated' : 'activated'}.`);
                                                        setConfirmModal(CONFIRM_CLOSED);
                                                        await fetchClientAccounts();
                                                    } catch {
                                                        toastError('Failed to update client account.');
                                                        setConfirmModal(CONFIRM_CLOSED);
                                                    }
                                                },
                                            })}>
                                                {selectedCa.isActive ? <ToggleLeft size={12} /> : <ToggleRight size={12} />} {selectedCa.isActive ? 'Deactivate' : 'Activate'}
                                            </button>
                                            <button type="button" className="rm2-btn-outline-sm rm2-btn-outline-sm--danger" title="Delete client account" onClick={() => setConfirmModal({
                                                isOpen: true, variant: 'danger', title: 'Delete Client Account',
                                                description: <>Permanently delete <strong>{selectedCa.name}</strong>? This action cannot be undone.</>,
                                                notice: 'All coordinator assignments linked to this client will also be removed.',
                                                confirmLabel: 'Delete',
                                                onConfirm: async () => {
                                                    try { await api.delete(`/api/client-accounts/${selectedCa.id}`); toastSuccess('Client account deleted.'); setConfirmModal(CONFIRM_CLOSED); await fetchClientAccounts(); } catch { toastError('Failed to delete client account.'); setConfirmModal(CONFIRM_CLOSED); }
                                                },
                                            })}>
                                                <Trash2 size={12} />
                                            </button>
                                        </div>
                                    </div>

                                    <div className="rm2-detail-tabs">
                                        <span className="rm2-detail-tab rm2-detail-tab--active">
                                            <Users size={13} /> Coordinators ({selectedCa.assignedCoordinators?.length ?? 0})
                                        </span>
                                    </div>

                                    {(!selectedCa.assignedCoordinators || selectedCa.assignedCoordinators.length === 0) ? (
                                        <div className="rm2-panel-empty"><Users size={22} /><span>No coordinators assigned to this client account yet.</span></div>
                                    ) : (
                                        <div className="rm2-info-grid">
                                            {selectedCa.assignedCoordinators.map(c => (
                                                <div key={c.userId} className="rm2-info-card">
                                                    <div className="rm2-info-card__icon rm2-stat-icon--purple"><UserCheck size={13} /></div>
                                                    <div className="rm2-info-card__body">
                                                        <div className="rm2-info-card__title">{c.fullName}</div>
                                                        <div className="rm2-info-card__desc">Assigned Account Coordinator</div>
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    )}

                                    <div className="rm2-summary-banner">
                                        <div className="rm2-summary-banner__left">
                                            <div className="rm2-summary-banner__icon"><Building2 size={16} /></div>
                                            <div>
                                                <h4 className="rm2-summary-banner__title">Client Account Summary</h4>
                                                <p className="rm2-summary-banner__text">
                                                    {selectedCa.name} ({selectedCa.code}) has {selectedCa.assignedCoordinators?.length ?? 0} assigned coordinator(s).
                                                </p>
                                            </div>
                                        </div>
                                    </div>
                                </>
                            )}
                        </div>
                    </div>

                    {caFormOpen && (
                        <FormModal isOpen onClose={() => setCaFormOpen(false)} title={editingCa ? 'Edit Client Account' : 'New Client Account'}
                            size="sm" confirmOnCancel dirty={!!(caForm.name || caForm.code)} isSubmitting={caActionLoading}
                            onSubmit={async () => {
                                const errs: Record<string, string> = {};
                                if (!caForm.name.trim()) errs.name = 'Name is required';
                                if (!caForm.code.trim()) errs.code = 'Code is required';
                                setCaErrors(errs); if (Object.keys(errs).length) return;
                                setCaActionLoading(true);
                                try {
                                    const url = editingCa ? `/api/client-accounts/${editingCa.id}` : '/api/client-accounts';
                                    const body = { name: caForm.name.trim(), code: caForm.code.trim(), description: caForm.description.trim() };
                                    const res = editingCa ? await api.put(url, body) : await api.post(url, body);
                                    toastSuccess(editingCa ? 'Client account updated.' : 'Client account created.');
                                    setCaFormOpen(false);
                                    await fetchClientAccounts();
                                } catch { toastError('Failed to save client account.'); }
                                setCaActionLoading(false);
                            }}
                        >
                            <div className="fm-field">
                                <label className="fm-label">Name <span style={{ color: 'var(--status-failed)' }}>*</span></label>
                                <input className={`fm-input${caErrors.name ? ' input-error' : ''}`} value={caForm.name} onChange={e => setCaForm(p => ({ ...p, name: e.target.value }))} placeholder="e.g. Acme Corp" />
                                {caErrors.name && <span className="field-err-msg">{caErrors.name}</span>}
                            </div>
                            <div className="fm-field">
                                <label className="fm-label">Code <span style={{ color: 'var(--status-failed)' }}>*</span></label>
                                <input className={`fm-input${caErrors.code ? ' input-error' : ''}`} value={caForm.code} onChange={e => setCaForm(p => ({ ...p, code: e.target.value }))} placeholder="e.g. ACME" />
                                {caErrors.code && <span className="field-err-msg">{caErrors.code}</span>}
                            </div>
                            <div className="fm-field">
                                <label className="fm-label">Description</label>
                                <textarea className="fm-input" value={caForm.description} onChange={e => setCaForm(p => ({ ...p, description: e.target.value }))} placeholder="Optional description..." rows={3} />
                            </div>
                        </FormModal>
                    )}

                    {assignModalOpen && (
                        <FormModal isOpen onClose={() => setAssignModalOpen(false)} title="Assign Client Accounts to Coordinator"
                            size="md" confirmOnCancel isSubmitting={caActionLoading}
                            onSubmit={async () => {
                                if (!assignCoordinator) { toastError('Select a coordinator.'); return; }
                                setCaActionLoading(true);
                                try {
                                    const res = await api.put(`/api/client-accounts/coordinators/${assignCoordinator}`, { clientAccountIds: Array.from(assignCaIds) });
                                    toastSuccess('Client accounts assigned.');
                                    setAssignModalOpen(false);
                                    await fetchClientAccounts();
                                } catch { toastError('Failed to assign client accounts.'); }
                                setCaActionLoading(false);
                            }}
                        >
                            <div className="fm-field">
                                <label className="fm-label">Coordinator</label>
                                <SearchableSelect
                                    value={assignCoordinator}
                                    onChange={val => setAssignCoordinator(val)}
                                    placeholder="Select a coordinator..."
                                    searchPlaceholder="Search coordinators..."
                                    options={coordinators.map(c => ({ value: c.employeeId, label: c.fullName }))}
                                    width="100%"
                                />
                            </div>
                            {assignCoordinator && (
                                <div className="fm-field">
                                    <label className="fm-label">Client Accounts</label>
                                    <div style={{ maxHeight: 240, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 8, padding: 8 }}>
                                        {clientAccounts.map(ca => (
                                            <label key={ca.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', cursor: 'pointer', borderRadius: 4, background: assignCaIds.has(ca.id) ? 'rgba(67,24,255,0.04)' : 'transparent' }}>
                                                <input type="checkbox" checked={assignCaIds.has(ca.id)}
                                                    onChange={() => setAssignCaIds(prev => { const next = new Set(prev); next.has(ca.id) ? next.delete(ca.id) : next.add(ca.id); return next; })} />
                                                <span style={{ fontWeight: 500, fontSize: 13 }}>{ca.name}</span>
                                                <code style={{ fontSize: 11, color: '#94a3b8' }}>{ca.code}</code>
                                            </label>
                                        ))}
                                        {clientAccounts.length === 0 && <span style={{ fontSize: 12, color: '#94a3b8' }}>No client accounts available.</span>}
                                    </div>
                                </div>
                            )}
                        </FormModal>
                    )}
                </>
            )}

            {/* ──────────────────────────── OVERVIEW TAB ────────────────────── */}
            {subTab === 'overview' && (() => {
                const activeDeptCount = departments.filter(d => d.status === 'Active' || d.isActive !== false).length;
                const inactiveDeptCount = departments.length - activeDeptCount;
                const activePosCount = positions.filter(p => p.status === 'Active' || p.isActive !== false).length;
                const inactivePosCount = positions.length - activePosCount;
                const totalEmployees = departments.reduce((s, d) => s + (d.employeeCount ?? 0), 0);

                const posByDept = departments.map(d => ({
                    dept: d,
                    posCount: positions.filter(p => p.departmentId === d.departmentId).length,
                    activePosCount: positions.filter(p => p.departmentId === d.departmentId && (p.status === 'Active' || p.isActive !== false)).length,
                })).sort((a, b) => b.posCount - a.posCount);
                const DIST_PER_PAGE = 5;
                const distTotalPages = Math.max(1, Math.ceil(posByDept.length / DIST_PER_PAGE));
                const safeDistPage = Math.min(distPage, distTotalPages);
                const pagedPosByDept = posByDept.slice((safeDistPage - 1) * DIST_PER_PAGE, safeDistPage * DIST_PER_PAGE);

                const deptDonutSlices = [
                    { label: 'Active', value: activeDeptCount },
                    { label: 'Inactive', value: inactiveDeptCount },
                ];
                const posDonutSlices = [
                    { label: 'Active', value: activePosCount },
                    { label: 'Inactive', value: inactivePosCount },
                ];

                return (
                    <>
                        <div className="rm2-stats-grid">
                            <StatusCard icon={<Building2 size={18} />} label="Total Departments" value={departments.length} subtext={`${activeDeptCount} active · ${inactiveDeptCount} inactive`} variant="teal" />
                            <StatusCard icon={<Briefcase size={18} />} label="Total Positions" value={positions.length} subtext={`${activePosCount} active · ${inactivePosCount} inactive`} variant="success" />
                            <StatusCard icon={<Shield size={18} />} label="Total Roles" value={roles.length} subtext={`${roles.filter(r => r.isSystemDefined).length} system · ${roles.filter(r => !r.isSystemDefined).length} custom`} variant="warning" />
                            <StatusCard icon={<Users size={18} />} label="Employees on Record" value={totalEmployees > 0 ? totalEmployees : '—'} subtext="Across all departments" variant="info" />
                        </div>

                        <div className="rm2-overview-layout">
                            <div className="rm2-overview-left">
                                <div className="rm2-overview-charts-row">
                                    <div className="rm2-overview-card">
                                        <div className="rm2-overview-card__header">
                                            <TrendingUp size={14} />
                                            <span>Department Overview</span>
                                        </div>
                                        {departments.length === 0 ? (
                                            <div className="rm2-overview-empty"><Building2 size={24} /><p>No departments yet</p></div>
                                        ) : (
                                            <div className="rm2-chart-area">
                                                <DonutChart slices={deptDonutSlices} total={departments.length} colors={['#00A99D', '#FFB547']} />
                                                <div className="rm2-chart-legend">
                                                    {deptDonutSlices.map((s, i) => s.value > 0 && (
                                                        <div key={i} className="rm2-legend-row">
                                                            <span className="rm2-legend-dot" style={{ background: ['#00A99D', '#FFB547'][i] }} />
                                                            <span>{s.label}</span>
                                                            <strong>{s.value} ({departments.length > 0 ? Math.round((s.value / departments.length) * 100) : 0}%)</strong>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                        )}
                                    </div>

                                    <div className="rm2-overview-card">
                                        <div className="rm2-overview-card__header">
                                            <TrendingUp size={14} />
                                            <span>Position Overview</span>
                                        </div>
                                        {positions.length === 0 ? (
                                            <div className="rm2-overview-empty"><Briefcase size={24} /><p>No positions yet</p></div>
                                        ) : (
                                            <div className="rm2-chart-area">
                                                <DonutChart slices={posDonutSlices} total={positions.length} colors={['#01B574', '#FFB547']} />
                                                <div className="rm2-chart-legend">
                                                    {posDonutSlices.map((s, i) => s.value > 0 && (
                                                        <div key={i} className="rm2-legend-row">
                                                            <span className="rm2-legend-dot" style={{ background: ['#01B574', '#FFB547'][i] }} />
                                                            <span>{s.label}</span>
                                                            <strong>{s.value} ({positions.length > 0 ? Math.round((s.value / positions.length) * 100) : 0}%)</strong>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                </div>

                                <div className="rm2-overview-card">
                                    <div className="rm2-overview-card__header">
                                        <BarChart2 size={14} />
                                        <span>Position Distribution by Department</span>
                                    </div>
                                    {posByDept.length === 0 ? (
                                        <div className="rm2-overview-empty"><Briefcase size={24} /><p>No data yet</p></div>
                                    ) : (
                                        <div className="rm2-dist-table-wrap">
                                            <table className="table-card-data-table rm2-dist-table">
                                                <thead>
                                                    <tr>
                                                        <th>Department</th>
                                                        <th style={{ textAlign: 'center' }}>Positions</th>
                                                        <th style={{ textAlign: 'center' }}>Active</th>
                                                        <th style={{ textAlign: 'center' }}>Employees</th>
                                                    </tr>
                                                </thead>
                                                <tbody>
                                                    {pagedPosByDept.map(({ dept, posCount, activePosCount }) => (
                                                            <tr key={dept.departmentId}>
                                                                <td>
                                                                    <div className="rm2-role-name-cell">
                                                                        <div className="rm2-role-icon rm2-role-icon--dept"><Building2 size={12} /></div>
                                                                        <div>
                                                                            <div className="rm2-role-name">{dept.name}</div>
                                                                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 2, flexWrap: 'wrap' }}>
                                                                                {dept.code && <span className="rm2-role-desc">{dept.code}</span>}
                                                                                <ActiveStatusBadge isActive={dept.status === 'Active' || dept.isActive !== false} />
                                                                            </div>
                                                                        </div>
                                                                    </div>
                                                                </td>
                                                                <td style={{ textAlign: 'center', fontWeight: 600 }}>{posCount}</td>
                                                                <td style={{ textAlign: 'center' }}>{activePosCount}</td>
                                                                <td style={{ textAlign: 'center' }}>{dept.employeeCount ?? 0}</td>
                                                            </tr>
                                                    ))}
                                                </tbody>
                                            </table>
                                            <div style={{ padding: '6px 12px 10px' }}>
                                                <MasterPager
                                                    total={posByDept.length}
                                                    page={safeDistPage}
                                                    totalPages={distTotalPages}
                                                    label="departments"
                                                    onPageChange={setDistPage}
                                                    perPage={DIST_PER_PAGE}
                                                />
                                            </div>
                                        </div>
                                    )}
                                </div>
                            </div>

                            <div className="rm2-overview-card rm2-overview-card--full-height">
                                <div className="rm2-overview-card__header">
                                    <Activity size={14} />
                                    <span>Organization Activity Log</span>
                                    <button className="rm2-refresh-btn" onClick={fetchAuditLog} title="Refresh">
                                        <RefreshCw size={12} className={auditLoading ? 'rm2-spin' : ''} />
                                    </button>
                                </div>
                                {auditLoading ? (
                                    <div className="rm2-overview-empty"><Loader2 size={20} className="rm2-spin" /></div>
                                ) : auditEntries.length === 0 ? (
                                    <div className="rm2-overview-empty">
                                        <Clock size={24} />
                                        <p>No activity logs yet</p>
                                        <span className="rm2-overview-empty__hint">Logs will appear here once backend audit logging is enabled.</span>
                                    </div>
                                ) : (
                                    <div className="rm2-audit-list">
                                        {auditEntries.map(entry => {
                                            const style = getAuditStyle(entry.action);
                                            return (
                                                <div key={entry.id} className="rm2-audit-item">
                                                    <div className="rm2-audit-icon" style={{ background: style.bg, color: style.color }}>
                                                        {style.icon}
                                                    </div>
                                                    <div className="rm2-audit-body">
                                                        <div className="rm2-audit-action">
                                                            <span className="rm2-audit-entity-type">{entry.entityType}</span>
                                                            {' '}{entry.action}
                                                            {entry.entityName && <> — <strong>{entry.entityName}</strong></>}
                                                        </div>
                                                        <div className="rm2-audit-meta">
                                                            by {entry.performedBy} · {formatRelativeTime(entry.performedAt)}
                                                            {entry.details && <span className="rm2-audit-detail"> · {entry.details}</span>}
                                                        </div>
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>
                        </div>
                    </>
                );
            })()}

            {/* ─── Confirmation Modal ───────────────────────────────────────── */}
            <ConfirmationModal
                isOpen={confirmModal.isOpen} variant={confirmModal.variant}
                title={confirmModal.title} description={confirmModal.description}
                notice={confirmModal.notice} confirmLabel={confirmModal.confirmLabel}
                isLoading={actionLoading} onConfirm={confirmModal.onConfirm}
                onCancel={() => setConfirmModal(CONFIRM_CLOSED)} />
        </div>
    );
}
