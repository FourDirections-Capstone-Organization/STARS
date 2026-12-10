import { useEffect, useState, useRef, useMemo } from 'react';
import {
    Building2, Briefcase, Users, ArrowRight, Loader2, AlertCircle, CheckCircle2,
    Plus, Pencil, Trash2, X, Search, RefreshCw, GitBranch, UserCircle2,
    Shield, Mail, Phone, Hash, XCircle, Eye, EyeOff, Lock, Download, Check, Layers, ChevronRight, ChevronDown, UserPlus,
    Filter, List, RotateCcw
} from 'lucide-react';
import html2canvas from 'html2canvas';
import jsPDF from 'jspdf';
import { useToast } from '../../../components/Toast/Toast';
import DataTable, { ActionsDropdown } from '../../../components/ui/DataTable';
import SubTabNav from '../../../components/ui/SubTabNav';
import FormModal from '../../../components/FormModal/FormModal';
import ConfirmationModal from '../../../components/ConfirmationModal/ConfirmationModal';
import StatusCard from '../../../components/StatusCard/StatusCard';
import StatusBadge from '../../../components/ui/StatusBadge';
import SearchableSelect from '../../../components/ui/SearchableSelect';
import './OrgStructureTab.css';
import api from '../../../api';
import EmployeeDashboard from './EmployeeDashboard/EmployeeDashboard';
import { getTabAuthItem } from '../../../components/Auth/authRedirect';

// ─── Types ────────────────────────────────────────────────────────────────────

type SubTab = 'org-chart' | 'hierarchy-mapping' | 'departments' | 'positions' | 'transfers';

interface DeptDTO {
    id: string;
    name: string;
    description?: string;
    isActive: boolean;
    createdAt: string;
    userCount: number;
    positionCount: number;
}

interface PosDTO {
    id: string;
    name: string;
    departmentId: string;
    departmentName?: string;
    isActive: boolean;
    createdAt: string;
    userCount: number;
}

interface EmployeeDTO {
    id: string;
    employeeNumber: string;
    firstName: string;
    middleName?: string;
    lastName: string;
    suffix?: string;
    email: string;
    role: string | number;
    departmentId?: string;
    departmentName?: string;
    jobPositionId?: string;
    jobPositionName?: string;
    isActive: boolean;
    isDeactivated: boolean;
}

interface TeamMemberDTO {
    userId: string;
    fullName: string;
    employeeNumber?: string;
    role?: string;
    department?: string;
    availabilityStatus?: string;
    isAvailable?: boolean;
    joinedAt?: string;
}

interface TeamDTO {
    id: string;
    name: string;
    departmentId?: string;
    departmentName?: string;
    description?: string;
    memberCount?: number;
    members?: TeamMemberDTO[];
}

interface HierarchyEmployeeDTO {
    id: string;
    employeeNumber: string;
    fullName: string;
    email: string;
    role: string;
    hierarchyLevel: string;
    hierarchyLevelNumber: number;
    departmentId?: string;
    departmentName?: string;
    jobPositionId?: string;
    jobPositionName?: string;
    isActive: boolean;
}

interface ConfirmState {
    isOpen: boolean;
    variant: 'danger' | 'warning' | 'info' | 'success' | 'neutral';
    title: string;
    description: React.ReactNode;
    confirmLabel?: string;
    onConfirm: () => void;
}

const CONFIRM_CLOSED: ConfirmState = { isOpen: false, variant: 'neutral', title: '', description: '', onConfirm: () => { } };

/**
 * Runs a confirmation modal's async action at most once at a time. The ref blocks a second
 * click that lands before React re-renders; the state drives the modal's isLoading.
 */
function useGuardedConfirm() {
    const [confirmLoading, setConfirmLoading] = useState(false);
    const inFlight = useRef(false);
    const runGuarded = async (action: () => Promise<void>) => {
        if (inFlight.current) return;
        inFlight.current = true;
        setConfirmLoading(true);
        try {
            await action();
        } finally {
            inFlight.current = false;
            setConfirmLoading(false);
        }
    };
    return { confirmLoading, runGuarded };
}

const ROLE_COLORS: Record<string, string> = {
    Manager: '#4318FF', Coordinator: '#00A99D', Dispatcher: '#FFB547',
    Encoder: '#01B574', Courier: '#E31A1A', Accountant: '#7551FF'
};

const ROLE_MAP: Record<number, string> = { 0: 'Manager', 1: 'Coordinator', 2: 'Dispatcher', 3: 'Encoder', 4: 'Courier', 5: 'Accountant' };

const toDisplayRole = (role: any): string => {
    if (typeof role === 'number') return ROLE_MAP[role] || String(role);
    if (typeof role === 'string') {
        const n = parseInt(role, 10);
        if (!isNaN(n)) return ROLE_MAP[n] || role;
        return role;
    }
    return String(role || '');
};

const deriveHierarchyLevel = (roleStr: string): { name: string; number: number } => {
    const r = toDisplayRole(roleStr);
    if (r === 'Manager') return { name: 'Manager', number: 1 };
    if (r === 'Coordinator') return { name: 'Coordinator', number: 2 };
    return { name: 'Dispatcher / Encoder / Courier', number: 3 };
};

const PER_PAGE = 10;

const buildName = (e: EmployeeDTO) => [e.firstName, e.middleName, e.lastName, e.suffix].filter(Boolean).join(' ');

// ─── Hierarchy Flow Header Banner ─────────────────────────────────────────────

function HierarchyFlowBanner({ onMapClick }: { onMapClick?: () => void }) {
    return (
        <div className="hierarchy-flow-banner">
            <div>
                <div className="hierarchy-flow-title">
                    <Layers size={18} color="var(--primary)" />
                    Corporate Hierarchy Model
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                    Auto-derived from system roles: Manager → Coordinator → Dispatcher / Encoder / Courier
                </div>
            </div>
            <div className="hierarchy-flow-steps">
                <div className="hierarchy-step-badge lvl-1">
                    <span>Level 1</span>
                    <strong>Manager</strong>
                </div>
                <div className="hierarchy-arrow-divider"><ChevronRight size={14} /></div>
                <div className="hierarchy-step-badge lvl-2">
                    <span>Level 2</span>
                    <strong>Coordinator</strong>
                </div>
                <div className="hierarchy-arrow-divider"><ChevronRight size={14} /></div>
                <div className="hierarchy-step-badge lvl-3">
                    <span>Level 3</span>
                    <strong>Dispatcher / Encoder / Courier</strong>
                </div>
                {onMapClick && (
                    <button className="btn btn-primary btn-sm" onClick={onMapClick} style={{ marginLeft: 8 }}>
                        <GitBranch size={13} />
                        Map Employee Hierarchy
                    </button>
                )}
            </div>
        </div>
    );
}

// ─── Defined Departments Banner ────────────────────────────────────────────────

function DefinedDepartmentsBanner({ onAssignClick }: { onAssignClick?: () => void }) {
    return (
        <div className="dept-flow-banner">
            <div>
                <div className="dept-flow-title">
                    <Building2 size={18} />
                    Default Department Structure
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                    These are the default system departments. Custom departments created in Organizational Structure are also supported for employee assignments and transfers.
                </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                <div className="dept-pills-row">
                    <div className="dept-pill pill-coord">
                        <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#00A99D' }} />
                        Coordinator &amp; Customer Service Team
                    </div>
                    <div className="dept-pill pill-dispatch">
                        <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#FFB547' }} />
                        Dispatch Team
                    </div>
                    <div className="dept-pill pill-forwarding">
                        <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#4318FF' }} />
                        Forwarding Team
                    </div>
                </div>
                {onAssignClick && (
                    <button
                        className="btn btn-cyan"
                        onClick={onAssignClick}
                        style={{
                            background: '#00A99D',
                            borderColor: '#00A99D',
                            color: '#ffffff',
                            fontWeight: 600,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 6,
                            padding: '8px 18px',
                            borderRadius: '8px',
                            boxShadow: '0 2px 8px rgba(0, 169, 157, 0.28)',
                            cursor: 'pointer'
                        }}
                    >
                        <UserPlus size={14} />
                        Assign Employee
                    </button>
                )}
            </div>
        </div>
    );
}

async function verifyUserPassword(password: string): Promise<void> {
    if (!password) {
        throw new Error('Please enter your password to authorize this action.');
    }
    const adminId = getTabAuthItem('employeeId') ?? '';
    const verifyRes = await api.post('/api/Auth/verify-password', { employeeID: adminId, password });
    const verifyData = verifyRes.data;
    if (!verifyData?.isSuccess) {
        throw new Error(verifyData?.message || verifyData?.Message || 'Incorrect password. Please try again.');
    }
}

function PasswordGateField({
    password,
    setPassword,
    showPassword,
    setShowPassword,
    errorMsg,
}: {
    password: string;
    setPassword: (v: string) => void;
    showPassword: boolean;
    setShowPassword: (v: boolean) => void;
    errorMsg: string;
}) {
    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginTop: 4 }}>
            <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--navy, #1A2238)', display: 'flex', alignItems: 'center', gap: 5 }}>
                <Lock size={12} color="var(--primary, #00A99D)" />
                Confirm Your Password <span style={{ color: '#dc2626' }}>*</span>
            </label>
            <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                <input
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={e => setPassword(e.target.value)}
                    placeholder="Enter your account password..."
                    autoComplete="current-password"
                    style={{
                        width: '100%',
                        height: 36,
                        padding: '0 36px 0 11px',
                        borderRadius: 8,
                        border: `1px solid ${errorMsg ? '#ef4444' : 'var(--border, #cbd5e1)'}`,
                        fontSize: 13,
                        outline: 'none',
                        boxSizing: 'border-box',
                    }}
                />
                <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    style={{
                        position: 'absolute',
                        right: 8,
                        border: 'none',
                        background: 'transparent',
                        color: '#64748b',
                        cursor: 'pointer',
                        display: 'inline-flex',
                        padding: 2,
                    }}
                >
                    {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
            </div>
            {errorMsg && (
                <span style={{ fontSize: 11.5, color: '#dc2626', display: 'flex', alignItems: 'center', gap: 4 }}>
                    <AlertCircle size={12} /> {errorMsg}
                </span>
            )}
        </div>
    );
}

// ─── View Members / Roster Modal ──────────────────────────────────────────────

function ViewMembersModal({ isOpen, onClose, title, members, icon }: {
    isOpen: boolean; onClose: () => void; title: string;
    members: EmployeeDTO[]; icon: React.ReactNode;
}) {
    const [search, setSearch] = useState('');
    const filtered = search
        ? members.filter(e => {
            const q = search.toLowerCase();
            return buildName(e).toLowerCase().includes(q)
                || e.employeeNumber.toLowerCase().includes(q)
                || e.email.toLowerCase().includes(q);
        })
        : members;

    return (
        <FormModal isOpen={isOpen} onClose={() => { setSearch(''); onClose(); }} title={title}
            subtitle={`${members.length} active member${members.length !== 1 ? 's' : ''}`}
            size="lg"
            footer={
                <button className="fm-btn fm-btn-primary" onClick={() => { setSearch(''); onClose(); }}>Close</button>
            }
        >
            <div className="table-card-search-input-wrap" style={{ marginBottom: 14, width: '100%' }}>
                <Search size={14} className="table-card-search-icon" />
                <input type="text" className="table-card-search-input" value={search}
                    onChange={e => setSearch(e.target.value)}
                    placeholder="Search roster by name, ID, or email..." />
            </div>
            {filtered.length === 0 ? (
                <div style={{ textAlign: 'center', padding: 30, color: 'var(--text-secondary)' }}>
                    {icon}
                    <p style={{ marginTop: 8, fontSize: 13 }}>No members match your search in this roster.</p>
                </div>
            ) : (
                <div style={{ maxHeight: 380, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 8 }}>
                    {filtered.map(e => {
                        const role = toDisplayRole(e.role);
                        const hLevel = deriveHierarchyLevel(role);
                        return (
                            <div key={e.id} style={{
                                display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                                padding: '10px 14px', borderBottom: '1px solid var(--border)',
                                transition: 'background 0.15s'
                            }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                    <div style={{
                                        width: 32, height: 32, borderRadius: '50%',
                                        background: ROLE_COLORS[role] || '#ccc', color: 'white',
                                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                                        fontSize: 11, fontWeight: 700, flexShrink: 0
                                    }}>
                                        {buildName(e).split(' ').map(s => s[0]).join('').slice(0, 2).toUpperCase()}
                                    </div>
                                    <div>
                                        <div style={{ fontSize: 13, fontWeight: 500 }}>{buildName(e)}</div>
                                        <div style={{ fontSize: 11, color: 'var(--text-secondary)', display: 'flex', gap: 8 }}>
                                            <span>#{e.employeeNumber}</span>
                                            <span>{e.jobPositionName || '—'}</span>
                                            <span>• Level {hLevel.number}: {hLevel.name}</span>
                                        </div>
                                    </div>
                                </div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                    <StatusBadge status={role} size="sm" />
                                    <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{e.departmentName || '—'}</span>
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}
        </FormModal>
    );
}

// ─── Org Chart Sub-Tab ────────────────────────────────────────────────────────

function OrgChartView({ departments, positions, employees, teams, onOpenMap, onSelectEmployee }: {
    departments: DeptDTO[]; positions: PosDTO[]; employees: EmployeeDTO[]; teams: TeamDTO[]; onOpenMap: (emp?: EmployeeDTO) => void; onSelectEmployee?: (empId: string) => void;
}) {
    const chartRef = useRef<HTMLDivElement>(null);
    const [pdfLoading, setPdfLoading] = useState(false);

    // Cascading Filter State: Department > Team > Employee Member
    const [filterDeptId, setFilterDeptId] = useState<string>('');
    const [filterTeamId, setFilterTeamId] = useState<string>('');
    const [filterEmployeeId, setFilterEmployeeId] = useState<string>('');
    const [treeSearch, setTreeSearch] = useState('');
    const [chartViewMode, setChartViewMode] = useState<'chart' | 'list'>('chart');
    const [listPage, setListPage] = useState(1);
    const [chartZoom, setChartZoom] = useState(100);
    const [expandedTreeDepts, setExpandedTreeDepts] = useState<Set<string>>(() => new Set());
    const [expandedTreeTeams, setExpandedTreeTeams] = useState<Set<string>>(() => new Set());

    const baseActiveEmps = useMemo(() => employees.filter(e => e.isActive && !e.isDeactivated), [employees]);

    // Selected department object
    const selectedDept = useMemo(() => {
        return departments.find(d => d.id === filterDeptId);
    }, [departments, filterDeptId]);

    // Available teams based on selected department
    const availableTeams = useMemo(() => {
        if (!filterDeptId) return teams;
        return teams.filter(t => {
            if (t.departmentId && t.departmentId.toLowerCase() === filterDeptId.toLowerCase()) return true;
            if (selectedDept && t.departmentName && t.departmentName.trim().toLowerCase() === selectedDept.name.trim().toLowerCase()) return true;
            return false;
        });
    }, [teams, filterDeptId, selectedDept]);

    // Selected team object
    const selectedTeam = useMemo(() => {
        return teams.find(t => t.id === filterTeamId);
    }, [teams, filterTeamId]);

    // Set of user IDs in selected team
    const teamMemberUserIds = useMemo(() => {
        if (!selectedTeam) return null;
        return new Set(selectedTeam.members?.map(m => m.userId) ?? []);
    }, [selectedTeam]);

    // Map of userId -> Team name (for displaying team badge on employee cards)
    const userTeamMap = useMemo(() => {
        const map = new Map<string, string>();
        teams.forEach(t => {
            t.members?.forEach(m => {
                map.set(m.userId, t.name);
            });
        });
        return map;
    }, [teams]);

    // Available employees in Employee dropdown based on Dept / Team filters
    const availableEmployees = useMemo(() => {
        return baseActiveEmps.filter(e => {
            if (filterDeptId) {
                const matchesDept = (e.departmentId && e.departmentId.toLowerCase() === filterDeptId.toLowerCase()) ||
                    (selectedDept && e.departmentName && e.departmentName.trim().toLowerCase() === selectedDept.name.trim().toLowerCase());
                if (!matchesDept) return false;
            }
            if (filterTeamId && teamMemberUserIds) {
                if (!teamMemberUserIds.has(e.id)) return false;
            }
            return true;
        });
    }, [baseActiveEmps, filterDeptId, selectedDept, filterTeamId, teamMemberUserIds]);

    // Filtered active employees rendered in the chart
    const activeEmps = useMemo(() => {
        return baseActiveEmps.filter(e => {
            // Department filter
            if (filterDeptId) {
                const matchesDept = (e.departmentId && e.departmentId.toLowerCase() === filterDeptId.toLowerCase()) ||
                    (selectedDept && e.departmentName && e.departmentName.trim().toLowerCase() === selectedDept.name.trim().toLowerCase());
                if (!matchesDept) return false;
            }

            // Team filter
            if (filterTeamId && teamMemberUserIds) {
                if (!teamMemberUserIds.has(e.id)) return false;
            }

            // Employee filter
            if (filterEmployeeId) {
                if (e.id !== filterEmployeeId) return false;
            }

            return true;
        });
    }, [baseActiveEmps, filterDeptId, selectedDept, filterTeamId, teamMemberUserIds, filterEmployeeId]);

    const byRole = (role: string) => activeEmps.filter(e => toDisplayRole(e.role) === role);
    const roles = ['Manager', 'Coordinator', 'Dispatcher', 'Encoder', 'Courier'];
    const hasRole = (r: string) => baseActiveEmps.some(e => toDisplayRole(e.role) === r);

    const managers = byRole('Manager');
    const coordinators = byRole('Coordinator');
    const staffMembers = activeEmps.filter(e => ['Dispatcher', 'Encoder', 'Courier', 'Accountant'].includes(toDisplayRole(e.role)));

    const hasActiveFilter = Boolean(filterDeptId || filterTeamId || filterEmployeeId);

    const clearFilters = () => {
        setFilterDeptId('');
        setFilterTeamId('');
        setFilterEmployeeId('');
    };

    const downloadPdf = async () => {
        if (!chartRef.current) return;
        setPdfLoading(true);
        try {
            const canvas = await html2canvas(chartRef.current, {
                scale: 2,
                useCORS: true,
                backgroundColor: '#ffffff',
            });
            const imgData = canvas.toDataURL('image/png');
            const pdf = new jsPDF('p', 'mm', 'a4');
            const pdfWidth = pdf.internal.pageSize.getWidth();
            const pdfHeight = (canvas.height * pdfWidth) / canvas.width;
            let heightLeft = pdfHeight;
            let position = 0;
            const pageHeight = pdf.internal.pageSize.getHeight();

            pdf.addImage(imgData, 'PNG', 0, position, pdfWidth, pdfHeight);
            heightLeft -= pageHeight;

            while (heightLeft > 0) {
                position -= pageHeight;
                pdf.addPage();
                pdf.addImage(imgData, 'PNG', 0, position, pdfWidth, pdfHeight);
                heightLeft -= pageHeight;
            }

            pdf.save('organizational-chart.pdf');
        } catch (err) {
            console.error('PDF generation failed:', err);
        } finally {
            setPdfLoading(false);
        }
    };

    if (!roles.some(r => hasRole(r))) {
        return (
            <div className="org-chart-container" style={{ padding: 60 }}>
                <Users size={32} style={{ opacity: 0.3, marginBottom: 8 }} />
                <div style={{ fontWeight: 600 }}>No employees assigned yet</div>
                <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>Add employees with roles to see the organizational chart.</div>
            </div>
        );
    }

    const activeDeptsList = departments.filter(d => d.isActive);
    const allExpanded = activeDeptsList.length > 0 && activeDeptsList.every(d => expandedTreeDepts.has(d.id));
    const toggleExpandAll = () => {
        if (allExpanded) {
            setExpandedTreeDepts(new Set());
            setExpandedTreeTeams(new Set());
        } else {
            setExpandedTreeDepts(new Set(activeDeptsList.map(d => d.id)));
            setExpandedTreeTeams(new Set(teams.map(t => t.id)));
        }
    };
    const toggleTreeDept = (deptId: string) => {
        setExpandedTreeDepts(prev => {
            const next = new Set(prev);
            if (next.has(deptId)) next.delete(deptId);
            else next.add(deptId);
            return next;
        });
    };
    const toggleTreeTeam = (teamId: string) => {
        setExpandedTreeTeams(prev => {
            const next = new Set(prev);
            if (next.has(teamId)) next.delete(teamId);
            else next.add(teamId);
            return next;
        });
    };

    const unassignedTreeEmps = baseActiveEmps.filter(e => !e.departmentId || !e.jobPositionId);

    const qTree = treeSearch.trim().toLowerCase();
    const visibleTreeDepts = activeDeptsList.filter(d => {
        if (!qTree) return true;
        if (d.name.toLowerCase().includes(qTree)) return true;
        const deptTeams = teams.filter(t => t.departmentId === d.id);
        return deptTeams.some(t => t.name.toLowerCase().includes(qTree));
    });

    const displayedActiveEmps = qTree
        ? activeEmps.filter(e =>
            buildName(e).toLowerCase().includes(qTree) ||
            (e.departmentName || '').toLowerCase().includes(qTree) ||
            (e.jobPositionName || '').toLowerCase().includes(qTree) ||
            toDisplayRole(e.role).toLowerCase().includes(qTree)
        )
        : activeEmps;

    const dispManagers = displayedActiveEmps.filter(e => toDisplayRole(e.role) === 'Manager');
    const dispCoordinators = displayedActiveEmps.filter(e => toDisplayRole(e.role) === 'Coordinator');
    const dispStaffMembers = displayedActiveEmps.filter(e => ['Dispatcher', 'Encoder', 'Courier'].includes(toDisplayRole(e.role)));

    const LIST_PER_PAGE = 8;
    const listTotalPages = Math.max(1, Math.ceil(displayedActiveEmps.length / LIST_PER_PAGE));
    const safeListPage = Math.min(listPage, listTotalPages);
    const pagedListEmps = displayedActiveEmps.slice((safeListPage - 1) * LIST_PER_PAGE, safeListPage * LIST_PER_PAGE);

    const deptListToRender = activeDeptsList.filter(d => {
        if (!filterDeptId) return true;
        return d.id === filterDeptId || (selectedDept && d.name.trim().toLowerCase() === selectedDept.name.trim().toLowerCase());
    });

    return (
        <div className="org-content">
            <div className="org-stats-grid">
                <StatusCard icon={<Building2 size={18} />} label="Total Departments" value={activeDeptsList.length} subtext="Active units" variant="teal" />
                <StatusCard icon={<Briefcase size={18} />} label="Total Positions" value={positions.filter(p => p.isActive).length} subtext="Defined roles" variant="info" />
                <StatusCard icon={<Users size={18} />} label="Total Employees" value={baseActiveEmps.length} subtext={`${dispManagers.length} mgr · ${dispCoordinators.length} coord`} variant="success" />
                <StatusCard icon={<Layers size={18} />} label="Teams & Levels" value={teams.length || 3} subtext="3 hierarchy tiers" variant="warning" />
            </div>

            <div className="org-split-layout">
                {/* Left Hierarchy Tree Panel */}
                <aside className="org-tree-panel">
                    <div className="org-tree-header">
                        <h3 className="org-tree-title"><Layers size={14} /> Hierarchy View</h3>
                        <button
                            type="button"
                            className="org-action-btn org-action-btn--primary"
                            style={{ height: 26, fontSize: 11, padding: '0 9px' }}
                            onClick={toggleExpandAll}
                        >
                            <Layers size={12} />
                            {allExpanded ? 'Collapse All' : 'Expand All'}
                        </button>
                    </div>

                    <div className="org-tree-search">
                        <Search size={13} className="org-tree-search__icon" />
                        <input
                            type="text"
                            className="org-tree-search__input"
                            placeholder="Search department, team, or member..."
                            value={treeSearch}
                            onChange={e => setTreeSearch(e.target.value)}
                        />
                    </div>

                    <div className="org-tree-list">
                        <button
                            type="button"
                            className={`org-tree-root-btn${!filterDeptId && !filterTeamId ? ' active' : ''}`}
                            onClick={clearFilters}
                        >
                            <span className="org-tree-label">
                                <Building2 size={14} />
                                <span>Corporate</span>
                            </span>
                            <span className="org-tree-count">({baseActiveEmps.length})</span>
                        </button>

                        {visibleTreeDepts.map(dept => {
                            const deptTeams = teams.filter(t => t.departmentId === dept.id);
                            const deptEmpCount = baseActiveEmps.filter(e =>
                                (e.departmentId && e.departmentId.toLowerCase() === dept.id.toLowerCase()) ||
                                (e.departmentName && e.departmentName.trim().toLowerCase() === dept.name.trim().toLowerCase())
                            ).length;
                            const isExpanded = expandedTreeDepts.has(dept.id) || !!qTree;
                            const isSelectedDept = filterDeptId === dept.id && !filterTeamId;

                            return (
                                <div key={dept.id}>
                                    <div className="org-tree-dept-row">
                                        <button
                                            type="button"
                                            className="org-tree-expand-btn"
                                            onClick={() => toggleTreeDept(dept.id)}
                                            aria-label={`Toggle ${dept.name}`}
                                        >
                                            {deptTeams.length > 0 ? (isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />) : <span style={{ width: 13 }} />}
                                        </button>
                                        <button
                                            type="button"
                                            className={`org-tree-dept-btn${isSelectedDept ? ' active' : ''}`}
                                            onClick={() => { setFilterDeptId(dept.id); setFilterTeamId(''); setFilterEmployeeId(''); }}
                                        >
                                            <span className="org-tree-label">
                                                <Building2 size={13} style={{ color: '#4318FF', flexShrink: 0 }} />
                                                <span>{dept.name}</span>
                                            </span>
                                            <span className="org-tree-count">({deptEmpCount})</span>
                                        </button>
                                    </div>

                                    {isExpanded && deptTeams.length > 0 && (
                                        <div className="org-tree-team-list">
                                            {deptTeams.map(tm => {
                                                const tmMembers = tm.members ?? [];
                                                const isTeamExpanded = expandedTreeTeams.has(tm.id) || !!qTree;
                                                return (
                                                    <div key={tm.id}>
                                                        <div className="org-tree-dept-row">
                                                            <button
                                                                type="button"
                                                                className="org-tree-expand-btn"
                                                                onClick={() => toggleTreeTeam(tm.id)}
                                                                aria-label={`Toggle ${tm.name}`}
                                                            >
                                                                {tmMembers.length > 0 ? (isTeamExpanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />) : <span style={{ width: 11 }} />}
                                                            </button>
                                                            <button
                                                                type="button"
                                                                className={`org-tree-team-btn${filterTeamId === tm.id ? ' active' : ''}`}
                                                                onClick={() => { setFilterDeptId(dept.id); setFilterTeamId(tm.id); setFilterEmployeeId(''); }}
                                                            >
                                                                <span className="org-tree-label">
                                                                    <Users size={12} style={{ color: '#00A99D', flexShrink: 0 }} />
                                                                    <span>{tm.name}</span>
                                                                </span>
                                                                <span className="org-tree-count">({tm.memberCount ?? tmMembers.length})</span>
                                                            </button>
                                                        </div>

                                                        {isTeamExpanded && tmMembers.length > 0 && (
                                                            <div className="org-tree-member-list">
                                                                {tmMembers.map(mbr => {
                                                                    const initials = mbr.fullName.split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase();
                                                                    return (
                                                                        <button
                                                                            key={mbr.userId}
                                                                            type="button"
                                                                            className="org-tree-member-btn"
                                                                            onClick={() => onSelectEmployee ? onSelectEmployee(mbr.userId) : undefined}
                                                                            title="Click to view employee dashboard"
                                                                        >
                                                                            <span className="org-tree-label">
                                                                                <span className="org-tree-member-avatar">{initials}</span>
                                                                                <span>{mbr.fullName}</span>
                                                                            </span>
                                                                            {mbr.role && <span className="org-tree-member-role">{mbr.role}</span>}
                                                                        </button>
                                                                    );
                                                                })}
                                                            </div>
                                                        )}
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>
                            );
                        })}

                        {unassignedTreeEmps.length > 0 && (
                            <div style={{ marginTop: 4, paddingTop: 6, borderTop: '1px dashed #e2e8f0' }}>
                                <div style={{ fontSize: 10.5, fontWeight: 700, color: '#d97706', padding: '2px 8px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                                    <span>Unassigned ({unassignedTreeEmps.length})</span>
                                    <button type="button" onClick={() => onOpenMap(unassignedTreeEmps[0])} style={{ border: 'none', background: 'transparent', color: '#00A99D', fontSize: 10.5, fontWeight: 700, cursor: 'pointer', padding: 0 }}>
                                        Map →
                                    </button>
                                </div>
                                <div className="org-tree-member-list" style={{ marginLeft: 8, paddingLeft: 10 }}>
                                    {unassignedTreeEmps.map(u => {
                                        const initials = `${u.firstName?.[0] ?? ''}${u.lastName?.[0] ?? ''}`.toUpperCase() || '?';
                                        return (
                                            <button key={u.id} type="button" className="org-tree-member-btn" onClick={() => onOpenMap(u)} title="Click to map hierarchy">
                                                <span className="org-tree-label">
                                                    <span className="org-tree-member-avatar" style={{ background: '#fef3c7', color: '#d97706' }}>{initials}</span>
                                                    <span>{buildName(u)}</span>
                                                </span>
                                                <span className="org-tree-member-role">{toDisplayRole(u.role)}</span>
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>
                        )}
                    </div>
                </aside>

                {/* Right Organizational Chart Panel */}
                <div className="org-chart-panel">
                    <div className="org-chart-panel-header">
                        <div className="org-chart-panel-title-wrap">
                            <div className="org-chart-panel-icon"><GitBranch size={17} /></div>
                            <div>
                                <h3 className="org-chart-panel-title">Corporate Organizational Chart</h3>
                                <p className="org-chart-panel-sub">Visual hierarchy: Manager → Coordinator → Dispatcher / Encoder / Courier</p>
                            </div>
                        </div>
                        <div className="org-chart-panel-actions">
                            <div className="org-view-toggle">
                                <button type="button" className={`org-view-toggle-btn${chartViewMode === 'chart' ? ' active' : ''}`} onClick={() => setChartViewMode('chart')}>
                                    <GitBranch size={11} /> Org Chart
                                </button>
                                <button type="button" className={`org-view-toggle-btn${chartViewMode === 'list' ? ' active' : ''}`} onClick={() => setChartViewMode('list')}>
                                    <List size={11} /> List
                                </button>
                            </div>
                            <button type="button" className="org-action-btn" onClick={downloadPdf} disabled={pdfLoading}>
                                {pdfLoading ? <Loader2 size={13} className="fm-spin" /> : <Download size={13} />}
                                {pdfLoading ? 'Generating...' : 'Download PDF'}
                            </button>
                            <button type="button" className="org-action-btn org-action-btn--primary" onClick={() => onOpenMap()}>
                                <GitBranch size={13} />
                                Map Hierarchy
                            </button>
                        </div>
                    </div>

                    {(hasActiveFilter || qTree) && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>Active:</span>
                            {filterDeptId && (
                                <span className="org-filter-chip">
                                    Dept: {selectedDept?.name || 'Selected'}
                                    <X size={11} onClick={() => { setFilterDeptId(''); setFilterTeamId(''); setFilterEmployeeId(''); }} />
                                </span>
                            )}
                            {filterTeamId && (
                                <span className="org-filter-chip">
                                    Team: {selectedTeam?.name || 'Selected'}
                                    <X size={11} onClick={() => { setFilterTeamId(''); setFilterEmployeeId(''); }} />
                                </span>
                            )}
                            {qTree && (
                                <span className="org-filter-chip">
                                    Search: "{treeSearch}"
                                    <X size={11} onClick={() => setTreeSearch('')} />
                                </span>
                            )}
                            <button type="button" className="btn btn-outline btn-sm" onClick={() => { clearFilters(); setTreeSearch(''); }} style={{ height: 24, fontSize: 10.5, padding: '0 8px' }}>
                                Reset
                            </button>
                            <span style={{ fontSize: 11, color: 'var(--text-secondary)', marginLeft: 'auto' }}>
                                Showing <strong>{displayedActiveEmps.length}</strong> of <strong>{baseActiveEmps.length}</strong> personnel
                            </span>
                        </div>
                    )}

                    {chartViewMode === 'list' ? (
                        displayedActiveEmps.length === 0 ? (
                            <div style={{ padding: '40px 20px', textAlign: 'center', fontSize: 12.5, color: 'var(--text-secondary)' }}>
                                No personnel matching the selected filter.
                            </div>
                        ) : (
                            <div className="org-list-table-wrap">
                                <table className="org-list-table">
                                    <thead>
                                        <tr>
                                            <th>Employee</th>
                                            <th>Role</th>
                                            <th>Department</th>
                                            <th>Job Position</th>
                                            <th>Team</th>
                                            <th style={{ width: 28 }} />
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {pagedListEmps.map(e => {
                                            const role = toDisplayRole(e.role);
                                            const initials = `${e.firstName?.[0] ?? ''}${e.lastName?.[0] ?? ''}`.toUpperCase() || '?';
                                            const roleColor = ROLE_COLORS[role] || '#64748b';
                                            const teamName = userTeamMap.get(e.id);
                                            return (
                                                <tr key={e.id} onClick={() => onSelectEmployee ? onSelectEmployee(e.id) : onOpenMap(e)} title="Click to view employee dashboard">
                                                    <td>
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                                                            <div className="org-directory-avatar">{initials}</div>
                                                            <div>
                                                                <div style={{ fontWeight: 700, fontSize: 12.5, color: 'var(--navy, #1A2238)' }}>{buildName(e)}</div>
                                                                <div style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>#{e.employeeNumber}</div>
                                                            </div>
                                                        </div>
                                                    </td>
                                                    <td>
                                                        <span style={{ fontSize: 11, fontWeight: 700, color: roleColor, background: `${roleColor}15`, padding: '2px 8px', borderRadius: 999 }}>
                                                            {role}
                                                        </span>
                                                    </td>
                                                    <td style={{ fontSize: 12 }}>{e.departmentName || <span style={{ color: '#94a3b8' }}>Unassigned</span>}</td>
                                                    <td style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{e.jobPositionName || '—'}</td>
                                                    <td style={{ fontSize: 11.5 }}>{teamName || <span style={{ color: '#94a3b8' }}>—</span>}</td>
                                                    <td><ChevronRight size={14} color="#94a3b8" /></td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                                <div className="org-list-pager">
                                    <span>
                                        Showing {(safeListPage - 1) * LIST_PER_PAGE + 1}–{Math.min(safeListPage * LIST_PER_PAGE, displayedActiveEmps.length)} of {displayedActiveEmps.length} personnel
                                    </span>
                                    <div className="org-list-pager-btns">
                                        <button type="button" className="org-list-pager-btn" disabled={safeListPage <= 1} onClick={() => setListPage(safeListPage - 1)}>‹</button>
                                        <span className="org-list-pager-btn active">{safeListPage}</span>
                                        <button type="button" className="org-list-pager-btn" disabled={safeListPage >= listTotalPages} onClick={() => setListPage(safeListPage + 1)}>›</button>
                                    </div>
                                </div>
                            </div>
                        )
                    ) : (
                        <div className="org-chart-container" ref={chartRef} style={{ zoom: `${chartZoom}%` }}>
                            {!roles.some(r => hasRole(r)) ? (
                                <div style={{ padding: '48px 20px', textAlign: 'center' }}>
                                    <Users size={28} style={{ opacity: 0.3, marginBottom: 8 }} />
                                    <div style={{ fontWeight: 600, fontSize: 13 }}>No employees assigned yet</div>
                                    <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Add employees with roles to see the organizational chart.</div>
                                </div>
                            ) : displayedActiveEmps.length === 0 ? (
                                <div style={{ padding: '40px 20px', textAlign: 'center' }}>
                                    <AlertCircle size={28} style={{ color: 'var(--primary)', opacity: 0.7, marginBottom: 8 }} />
                                    <div style={{ fontWeight: 600, fontSize: 13 }}>No personnel matching the selected filter</div>
                                    <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 10 }}>
                                        Try selecting a different Department, Team, or search term.
                                    </div>
                                    <button type="button" className="btn btn-outline btn-sm" onClick={() => { clearFilters(); setTreeSearch(''); }}>
                                        <X size={12} /> Reset Filter
                                    </button>
                                </div>
                            ) : (
                                <>
                                    {/* Level 1: Management */}
                                    <div className="org-chart-level">
                                        <div className="org-chart-level-header">
                                            <span className="org-chart-level-label" style={{ borderLeft: '3px solid #4318FF' }}>
                                                Level 1: Manager ({dispManagers.length})
                                            </span>
                                        </div>
                                        <div className="org-chart-level-row">
                                            {dispManagers.length === 0 ? (
                                                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', fontStyle: 'italic' }}>
                                                    {hasActiveFilter ? 'No Manager matching selected filter' : 'No Manager assigned'}
                                                </div>
                                            ) : (
                                                dispManagers.map(e => (
                                                    <div key={e.id} className="org-chart-node" onClick={() => onSelectEmployee ? onSelectEmployee(e.id) : onOpenMap(e)} title="Click to view employee dashboard">
                                                        <div className="org-chart-node-card manager-card">
                                                            <div className="node-role" style={{ color: ROLE_COLORS.Manager }}>Manager</div>
                                                            <div style={{ fontSize: 12.5, fontWeight: 700 }}>{buildName(e)}</div>
                                                            <div className="node-count">#{e.employeeNumber} • {e.departmentName || 'Coordinator & Customer Service Team'}</div>
                                                            {userTeamMap.get(e.id) && (
                                                                <div className="node-team-tag">Team: {userTeamMap.get(e.id)}</div>
                                                            )}
                                                        </div>
                                                    </div>
                                                ))
                                            )}
                                        </div>
                                    </div>

                                    <div className="org-chart-connector" />

                                    {/* Level 2: Coordinators */}
                                    <div className="org-chart-level">
                                        <div className="org-chart-level-header">
                                            <span className="org-chart-level-label" style={{ borderLeft: '3px solid #00A99D' }}>
                                                Level 2: Coordinator ({dispCoordinators.length})
                                            </span>
                                        </div>
                                        <div className="org-chart-level-row">
                                            {dispCoordinators.length === 0 ? (
                                                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', fontStyle: 'italic' }}>
                                                    {hasActiveFilter ? 'No Coordinators matching selected filter' : 'No Coordinators assigned'}
                                                </div>
                                            ) : (
                                                dispCoordinators.map(e => (
                                                    <div key={e.id} className="org-chart-node" onClick={() => onSelectEmployee ? onSelectEmployee(e.id) : onOpenMap(e)} title="Click to view employee dashboard">
                                                        <div className="org-chart-node-card coordinator-card">
                                                            <div className="node-role" style={{ color: ROLE_COLORS.Coordinator }}>Coordinator</div>
                                                            <div style={{ fontSize: 12.5, fontWeight: 700 }}>{buildName(e)}</div>
                                                            <div className="node-count">#{e.employeeNumber} • {e.departmentName || '—'}</div>
                                                            <div style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>{e.jobPositionName || 'Operations Lead'}</div>
                                                            {userTeamMap.get(e.id) && (
                                                                <div className="node-team-tag">Team: {userTeamMap.get(e.id)}</div>
                                                            )}
                                                        </div>
                                                    </div>
                                                ))
                                            )}
                                        </div>
                                    </div>

                                    <div className="org-chart-connector" />

                                    {/* Level 3: Execution Staff (Dispatcher / Encoder / Courier) */}
                                    <div className="org-chart-level">
                                        <div className="org-chart-level-header">
                                            <span className="org-chart-level-label" style={{ borderLeft: '3px solid #FFB547' }}>
                                                Level 3: Dispatcher / Encoder / Courier ({dispStaffMembers.length})
                                            </span>
                                        </div>
                                        <div className="org-chart-level-row" style={{ alignItems: 'flex-start' }}>
                                            {dispStaffMembers.length === 0 ? (
                                                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', fontStyle: 'italic', padding: 10 }}>
                                                    {hasActiveFilter ? 'No Execution Staff matching selected filter' : 'No Execution Staff assigned'}
                                                </div>
                                            ) : (
                                                deptListToRender.map(dept => {
                                                    const staff = dispStaffMembers.filter(e =>
                                                        (e.departmentId && e.departmentId.toLowerCase() === dept.id.toLowerCase()) ||
                                                        (e.departmentName && e.departmentName.trim().toLowerCase() === dept.name.trim().toLowerCase())
                                                    );
                                                    if (staff.length === 0) return null;
                                                    return (
                                                        <div key={dept.id} className="org-chart-department-group">
                                                            <div className="dept-header">
                                                                <span>{dept.name}</span>
                                                                <span style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-secondary)' }}>({staff.length})</span>
                                                            </div>
                                                            <div className="dept-members">
                                                                {staff.map(e => {
                                                                    const role = toDisplayRole(e.role);
                                                                    return (
                                                                        <div key={e.id} className="dept-member"
                                                                            style={{ borderLeft: `3px solid ${ROLE_COLORS[role] || '#ccc'}` }}
                                                                            onClick={() => onSelectEmployee ? onSelectEmployee(e.id) : onOpenMap(e)} title="Click to view employee dashboard">
                                                                            <div>
                                                                                <div style={{ fontWeight: 600, fontSize: 11.5 }}>{buildName(e)}</div>
                                                                                <div style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
                                                                                    #{e.employeeNumber} • {e.jobPositionName || '—'}
                                                                                    {userTeamMap.get(e.id) && ` • Team: ${userTeamMap.get(e.id)}`}
                                                                                </div>
                                                                            </div>
                                                                            <span style={{ fontSize: 10.5, color: ROLE_COLORS[role] || '#999', fontWeight: 700 }}>{role}</span>
                                                                        </div>
                                                                    );
                                                                })}
                                                            </div>
                                                        </div>
                                                    );
                                                })
                                            )}
                                        </div>
                                    </div>
                                </>
                            )}
                        </div>
                    )}

                    <div className="org-chart-footer-bar">
                        <span>Click on any employee card to view their dashboard, or select a department on the left to filter.</span>
                        {chartViewMode === 'chart' && (
                            <div className="org-zoom-controls">
                                <button type="button" className="org-zoom-btn" onClick={() => setChartZoom(z => Math.max(70, z - 10))} title="Zoom out">−</button>
                                <span className="org-zoom-val">{chartZoom}%</span>
                                <button type="button" className="org-zoom-btn" onClick={() => setChartZoom(z => Math.min(130, z + 10))} title="Zoom in">+</button>
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
}

// ─── Hierarchy Mapping Form & Sub-Tab ─────────────────────────────────────────

function HierarchyMappingView({
    employees, departments, positions, selectedInitialEmployee, onComplete
}: {
    employees: EmployeeDTO[];
    departments: DeptDTO[];
    positions: PosDTO[];
    selectedInitialEmployee?: EmployeeDTO | null;
    onComplete: () => void;
}) {
    const { success, error } = useToast();
    const [searchQuery, setSearchQuery] = useState('');
    const [selectedEmp, setSelectedEmp] = useState<EmployeeDTO | null>(selectedInitialEmployee || null);
    const [targetDeptId, setTargetDeptId] = useState('');
    const [targetPosId, setTargetPosId] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [apiErr, setApiErr] = useState('');
    const [confirmModal, setConfirmModal] = useState(false);
    const [successModal, setSuccessModal] = useState(false);
    const [successMessage, setSuccessMessage] = useState('');

    useEffect(() => {
        if (selectedInitialEmployee) {
            setSelectedEmp(selectedInitialEmployee);
            setTargetDeptId(selectedInitialEmployee.departmentId || '');
            setTargetPosId(selectedInitialEmployee.jobPositionId || '');
        }
    }, [selectedInitialEmployee]);

    const activeEmps = employees.filter(e => e.isActive && !e.isDeactivated);
    const filteredEmps = searchQuery
        ? activeEmps.filter(e => {
            const name = buildName(e).toLowerCase();
            const num = e.employeeNumber.toLowerCase();
            const q = searchQuery.toLowerCase();
            return name.includes(q) || num.includes(q) || e.email.toLowerCase().includes(q);
        })
        : activeEmps.slice(0, 25);

    const handleSelectEmployee = (emp: EmployeeDTO) => {
        setSelectedEmp(emp);
        setTargetDeptId(emp.departmentId || '');
        setTargetPosId(emp.jobPositionId || '');
        setApiErr('');
    };

    const targetPositions = targetDeptId
        ? positions.filter(p => p.departmentId === targetDeptId && p.isActive)
        : [];

    const currentRole = selectedEmp ? toDisplayRole(selectedEmp.role) : '';
    const computedLevel = selectedEmp ? deriveHierarchyLevel(currentRole) : null;

    const [gatePassword, setGatePassword] = useState('');
    const [showGatePassword, setShowGatePassword] = useState(false);
    const [gateError, setGateError] = useState('');

    const handleValidateAndSubmit = () => {
        if (!selectedEmp) {
            setApiErr('Please select an employee account from the database.');
            return;
        }
        setApiErr('');
        setGatePassword('');
        setGateError('');
        setShowGatePassword(false);
        setConfirmModal(true);
    };

    const executeMapping = async () => {
        if (!selectedEmp) return;
        setSubmitting(true);
        setGateError('');
        setApiErr('');
        try {
            await verifyUserPassword(gatePassword);
        } catch (err: any) {
            setGateError(err.response?.data?.message || err.message || 'Incorrect password. Please try again.');
            setSubmitting(false);
            return;
        }
        try {
            await api.post('/api/Hierarchy/map', {
                employeeId: selectedEmp.id,
                departmentId: targetDeptId || null,
                jobPositionId: targetPosId || null
            });

            const empName = buildName(selectedEmp);
            const deptName = departments.find(d => d.id === targetDeptId)?.name || 'Unassigned';
            const posName = positions.find(p => p.id === targetPosId)?.name || 'Unassigned';

            success('Hierarchy mapping saved successfully.');
            setSuccessMessage(`Hierarchy position confirmed for ${empName} (Level ${computedLevel?.number}: ${computedLevel?.name}, Role: ${currentRole}, Department: ${deptName}, Position: ${posName}). Audit log recorded.`);
            setConfirmModal(false);
            setSuccessModal(true);
            onComplete();
        } catch (err: any) {
            setApiErr(err.response?.data?.message || err.response?.data?.Message || 'Failed to save hierarchy mapping.');
            setConfirmModal(false);
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <div className="org-content">
            <HierarchyFlowBanner />

            <div className="hierarchy-mapping-layout">
                {/* Left Panel: Employee Search & Select (Criteria 1 & 4) */}
                <div className="hierarchy-mapping-panel">
                    <h4 className="hierarchy-mapping-title" style={{ margin: 0, fontSize: 13.5 }}>
                        <Search size={14} color="var(--primary)" />
                        Select Employee Account
                    </h4>
                    <p style={{ fontSize: 11.5, color: 'var(--text-secondary)', margin: 0 }}>
                        Search and select an active employee to map their corporate hierarchy position.
                    </p>

                    <div className="org-tree-search">
                        <Search size={13} className="org-tree-search__icon" />
                        <input
                            type="text"
                            className="org-tree-search__input"
                            value={searchQuery}
                            onChange={e => setSearchQuery(e.target.value)}
                            placeholder="Search by Employee ID, Name, or Email..."
                        />
                    </div>

                    <div className="employee-select-list">
                        {filteredEmps.length === 0 ? (
                            <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-secondary)', fontSize: 13 }}>
                                No employee accounts matched your search.
                            </div>
                        ) : (
                            filteredEmps.map(e => {
                                const role = toDisplayRole(e.role);
                                const lvl = deriveHierarchyLevel(role);
                                return (
                                    <div
                                        key={e.id}
                                        className={`employee-select-item${selectedEmp?.id === e.id ? ' selected' : ''}`}
                                        onClick={() => handleSelectEmployee(e)}
                                    >
                                        <div>
                                            <div className="esi-name">{buildName(e)}</div>
                                            <div className="esi-detail">
                                                ID: <strong>#{e.employeeNumber}</strong> • {role}
                                            </div>
                                        </div>
                                        <div style={{ textAlign: 'right' }}>
                                            <span style={{ fontSize: 11, fontWeight: 600, color: ROLE_COLORS[role] || '#666' }}>
                                                Lvl {lvl.number}
                                            </span>
                                            <div style={{ fontSize: 10, color: 'var(--text-secondary)' }}>{e.departmentName || '—'}</div>
                                        </div>
                                    </div>
                                );
                            })
                        )}
                    </div>

                    <div className="employee-select-footer">
                        <span>Showing {filteredEmps.length} active employee{filteredEmps.length !== 1 ? 's' : ''}</span>
                        {selectedEmp && (
                            <span style={{ color: 'var(--primary)', fontWeight: 600 }}>
                                Selected: #{selectedEmp.employeeNumber}
                            </span>
                        )}
                    </div>
                </div>

                <div className="hierarchy-mapping-divider" />

                {/* Right Panel: Hierarchy Mapping Form (Criteria 1, 2, 6, 7, 8) */}
                <div className="hierarchy-mapping-panel">
                    <h4 className="hierarchy-mapping-title" style={{ margin: 0, fontSize: 13.5 }}>
                        <GitBranch size={14} color="var(--primary)" />
                        Hierarchy Mapping Form
                    </h4>
                    <p style={{ fontSize: 11.5, color: 'var(--text-secondary)', margin: 0 }}>
                        Hierarchy level is automatically computed from the employee's system role. Confirm position alignment.
                    </p>

                    {selectedEmp ? (
                        <div className="hierarchy-form-group">
                            {/* Employee ID (Search Field / DB Verified) */}
                            <div className="h-field">
                                <label className="h-label">
                                    <span>Employee ID</span>
                                    <span style={{ color: 'var(--status-active)', fontSize: 11, fontWeight: 700 }}>✓ Verified Account</span>
                                </label>
                                <div className="h-display-box">
                                    <span><strong>#{selectedEmp.employeeNumber}</strong> — {buildName(selectedEmp)}</span>
                                    <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{selectedEmp.email}</span>
                                </div>
                            </div>

                            {/* System Role (Display Field derived from FR-009) */}
                            <div className="h-field">
                                <label className="h-label">
                                    <span>System Role</span>
                                    <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}></span>
                                </label>
                                <div className="h-display-box">
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                        <div style={{ width: 10, height: 10, borderRadius: '50%', background: ROLE_COLORS[currentRole] || '#999' }} />
                                        <strong>{currentRole}</strong>
                                    </div>
                                    <StatusBadge status={currentRole} size="sm" />
                                </div>
                            </div>

                            {/* Hierarchy Level (System-Computed) */}
                            <div className="h-field">
                                <label className="h-label">
                                    <span>Hierarchy Level</span>

                                </label>
                                <div className="h-display-box computed">
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                        <Layers size={16} />
                                        <strong>Level {computedLevel?.number}: {computedLevel?.name}</strong>
                                    </div>
                                    <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 6, background: '#dcfce7', color: '#15803d' }}>
                                        Level {computedLevel?.number}
                                    </span>
                                </div>
                            </div>

                            {/* Department Assignment */}
                            <div className="h-field">
                                <label className="h-label">
                                    <span>Assigned Department</span>
                                </label>
                                <SearchableSelect
                                    value={targetDeptId}
                                    onChange={val => {
                                        setTargetDeptId(val);
                                        setTargetPosId('');
                                    }}
                                    placeholder="Unassigned"
                                    searchPlaceholder="Search departments..."
                                    options={departments.filter(d => d.isActive).map(d => ({ value: d.id, label: d.name }))}
                                    width="100%"
                                />
                            </div>

                            {/* Job Position Assignment */}
                            <div className="h-field">
                                <label className="h-label">
                                    <span>Assigned Job Position</span>
                                </label>
                                <SearchableSelect
                                    value={targetPosId}
                                    onChange={val => setTargetPosId(val)}
                                    disabled={!targetDeptId}
                                    placeholder={targetDeptId ? 'Select job position (Optional)' : 'Select department first'}
                                    searchPlaceholder="Search positions..."
                                    options={targetPositions.map(p => ({ value: p.id, label: p.name }))}
                                    width="100%"
                                />
                            </div>

                            {/* Hierarchy Consistency Validation */}
                            <div className="h-validation-banner">
                                <CheckCircle2 size={16} style={{ flexShrink: 0 }} />
                                <div>
                                    <strong>Validated:</strong> Assigned position is consistent with <strong>Level {computedLevel?.number} ({computedLevel?.name})</strong>.
                                </div>
                            </div>

                            {apiErr && (
                                <div className="transfer-error">
                                    <AlertCircle size={15} />
                                    <span>{apiErr}</span>
                                </div>
                            )}

                            <button
                                type="button"
                                className="org-action-btn org-action-btn--primary"
                                style={{ marginTop: 10, height: 38, width: '100%', display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 8, fontSize: 13 }}
                                onClick={handleValidateAndSubmit}
                                disabled={submitting}
                            >
                                {submitting ? <Loader2 size={16} className="fm-spin" /> : <Check size={16} />}
                                {submitting ? 'Validating & Saving...' : 'Save Hierarchy Mapping'}
                            </button>
                        </div>
                    ) : (
                        <div style={{ padding: 48, textAlign: 'center', color: 'var(--text-secondary)', background: 'var(--bg-input)', borderRadius: 10, border: '1px dashed var(--border)' }}>
                            <UserCircle2 size={36} style={{ opacity: 0.3, marginBottom: 10 }} />
                            <div style={{ fontWeight: 600, fontSize: 14 }}>No employee selected</div>
                            <p style={{ fontSize: 12, marginTop: 4 }}>Select an employee account from the left panel to map or confirm their hierarchy position.</p>
                        </div>
                    )}
                </div>
            </div>

            {/* Confirmation Modal */}
            <ConfirmationModal
                isOpen={confirmModal}
                variant="info"
                title="Confirm Hierarchy Mapping"
                description={
                    selectedEmp && computedLevel ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                            <div>Confirm hierarchy position mapping for <strong>{buildName(selectedEmp)}</strong> (ID: #{selectedEmp.employeeNumber})?</div>
                            <div style={{ background: '#f8fafc', padding: '10px 14px', borderRadius: 8, fontSize: 13, border: '1px solid var(--border)' }}>
                                <div><strong>Hierarchy Level:</strong> Level {computedLevel.number} ({computedLevel.name})</div>
                                <div><strong>System Role:</strong> {currentRole}</div>
                                <div><strong>Department:</strong> {departments.find(d => d.id === targetDeptId)?.name || 'Unassigned'}</div>
                                <div><strong>Job Position:</strong> {positions.find(p => p.id === targetPosId)?.name || 'Unassigned'}</div>
                            </div>
                            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                                Saving will update the corporate hierarchy position and record an entry in the Audit Log.
                            </div>
                            <PasswordGateField
                                password={gatePassword}
                                setPassword={v => { setGatePassword(v); if (gateError) setGateError(''); }}
                                showPassword={showGatePassword}
                                setShowPassword={setShowGatePassword}
                                errorMsg={gateError}
                            />
                        </div>
                    ) : ''
                }
                confirmLabel="Confirm & Save"
                isLoading={submitting}
                onConfirm={executeMapping}
                onCancel={() => { setConfirmModal(false); setGatePassword(''); setGateError(''); }}
            />

            {/* Success Modal */}
            {successModal && (
                <FormModal
                    isOpen={true}
                    onClose={() => setSuccessModal(false)}
                    title="Hierarchy Mapping Saved"
                    subtitle="Corporate hierarchy and audit log updated"
                    size="sm"
                >
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: 10, padding: '12px 14px', marginBottom: 16, fontSize: 13, color: '#065f46' }}>
                        <CheckCircle2 size={18} style={{ flexShrink: 0, marginTop: 2 }} />
                        <div>{successMessage}</div>
                    </div>
                    <button className="btn btn-primary" style={{ width: '100%' }} onClick={() => setSuccessModal(false)}>
                        Done
                    </button>
                </FormModal>
            )}
        </div>
    );
}

// ─── Department Assignment Modal (Department Assignment Form) ──────────────────

function DepartmentAssignmentModal({
    isOpen, onClose, employees, departments, positions, onAssigned, initialDepartment = null
}: {
    isOpen: boolean;
    onClose: () => void;
    employees: EmployeeDTO[];
    departments: DeptDTO[];
    positions: PosDTO[];
    onAssigned: () => void;
    initialDepartment?: DeptDTO | null;
}) {
    const { success, error } = useToast();
    const [search, setSearch] = useState('');
    const [selectedEmp, setSelectedEmp] = useState<EmployeeDTO | null>(null);
    const [selectedDeptId, setSelectedDeptId] = useState(initialDepartment?.id ?? '');
    const [selectedPosId, setSelectedPosId] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [apiErr, setApiErr] = useState('');
    const [confirmModal, setConfirmModal] = useState(false);
    const [successModal, setSuccessModal] = useState(false);
    const [successMsg, setSuccessMsg] = useState('');

    const activeEmps = employees.filter(e => e.isActive && !e.isDeactivated);
    const filteredEmps = search
        ? activeEmps.filter(e => {
            const q = search.toLowerCase();
            return buildName(e).toLowerCase().includes(q)
                || e.employeeNumber.toLowerCase().includes(q)
                || e.email.toLowerCase().includes(q);
        })
        : activeEmps.slice(0, 15);

    const targetPositions = selectedDeptId
        ? positions.filter(p => p.departmentId === selectedDeptId && p.isActive)
        : [];

    // Re-bind to the department the modal was opened from.
    const initialDeptId = initialDepartment?.id ?? '';
    useEffect(() => {
        setSelectedDeptId(initialDeptId);
        setSelectedPosId('');
    }, [initialDeptId]);

    const handleSelect = (emp: EmployeeDTO) => {
        setSelectedEmp(emp);
        if (initialDeptId) {
            // Keep the department the user clicked Assign on; only carry the
            // position over when the employee is already in that department.
            setSelectedDeptId(initialDeptId);
            setSelectedPosId(emp.departmentId === initialDeptId ? (emp.jobPositionId || '') : '');
        } else {
            setSelectedDeptId(emp.departmentId || '');
            setSelectedPosId(emp.jobPositionId || '');
        }
        setApiErr('');
    };

    const handleValidate = () => {
        if (!selectedEmp) {
            setApiErr('Please select an employee account (must exist in database).');
            return;
        }
        if (!selectedDeptId) {
            setApiErr('Department is required. Select a department.');
            return;
        }
        setApiErr('');
        setConfirmModal(true);
    };

    const doAssign = async () => {
        if (!selectedEmp || !selectedDeptId) return;
        setSubmitting(true);
        setApiErr('');
        try {
            await api.post('/api/Department/assign', {
                employeeId: selectedEmp.id,
                departmentId: selectedDeptId,
                jobPositionId: selectedPosId || null
            });

            const deptName = departments.find(d => d.id === selectedDeptId)?.name || '';
            const msg = `Employee ${buildName(selectedEmp)} (#${selectedEmp.employeeNumber}) assigned to ${deptName}. Audit log recorded.`;
            success('Department assignment updated successfully.');
            setSuccessMsg(msg);
            setConfirmModal(false);
            setSuccessModal(true);
            onAssigned();
        } catch (err: any) {
            setApiErr(err.response?.data?.message || err.response?.data?.Message || 'Failed to assign employee to department.');
            setConfirmModal(false);
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <>
            <FormModal
                isOpen={isOpen && !successModal}
                onClose={onClose}
                title="Department Assignment Form"
                subtitle="Assign an employee account to a department."
                size="lg"
            >
                {initialDepartment && (
                    <div
                        data-testid="assign-context-banner"
                        style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'rgba(0, 169, 157, 0.08)', border: '1px solid rgba(0, 169, 157, 0.25)', borderRadius: 8, padding: '8px 12px', marginBottom: 14, fontSize: 13 }}
                    >
                        <Building2 size={15} color="#00A99D" />
                        <span>Assigning to: <strong>{initialDepartment.name}</strong></span>
                    </div>
                )}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.1fr', gap: 20 }}>
                    {/* Employee Search / Select Field */}
                    <div>
                        <label className="h-label" style={{ marginBottom: 6 }}>
                            <span>Select Employee</span>
                        </label>
                        <div className="table-card-search-input-wrap" style={{ marginBottom: 10, width: '100%' }}>
                            <Search size={14} className="table-card-search-icon" />
                            <input
                                type="text"
                                className="table-card-search-input"
                                value={search}
                                onChange={e => setSearch(e.target.value)}
                                placeholder="Search by Employee ID, Name, or Email..."
                            />
                        </div>
                        <div className="employee-select-list" style={{ maxHeight: 260 }}>
                            {filteredEmps.length === 0 ? (
                                <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-secondary)', fontSize: 12 }}>
                                    No employee accounts found.
                                </div>
                            ) : (
                                filteredEmps.map(e => (
                                    <div
                                        key={e.id}
                                        className={`employee-select-item${selectedEmp?.id === e.id ? ' selected' : ''}`}
                                        onClick={() => handleSelect(e)}
                                    >
                                        <div style={{ flex: 1, minWidth: 0 }}>
                                            <div className="esi-name">{buildName(e)}</div>
                                            <div className="esi-detail">ID: #{e.employeeNumber} • {toDisplayRole(e.role)}</div>
                                        </div>
                                        {initialDeptId && e.departmentId === initialDeptId ? (
                                            <span
                                                title={`Already in ${initialDepartment?.name ?? ''}`}
                                                style={{ fontSize: 11, fontWeight: 600, color: '#047857', background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: 999, padding: '2px 8px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '50%', marginLeft: 8 }}
                                            >
                                                Already in {initialDepartment?.name}
                                            </span>
                                        ) : (
                                            <span style={{ fontSize: 11, color: 'var(--text-secondary)', maxWidth: '50%', textAlign: 'right', marginLeft: 8 }}>{e.departmentName || 'Unassigned'}</span>
                                        )}
                                    </div>
                                ))
                            )}
                        </div>
                    </div>

                    {/* Department Dropdown & Position Fields */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                        {selectedEmp ? (
                            <>
                                <div className="h-field">
                                    <label className="h-label">Selected Employee</label>
                                    <div className="h-display-box">
                                        <span><strong>#{selectedEmp.employeeNumber}</strong> — {buildName(selectedEmp)}</span>
                                        <StatusBadge status={toDisplayRole(selectedEmp.role)} size="sm" />
                                    </div>
                                    <div data-testid="assign-current-dept" style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 4 }}>
                                        Current: {selectedEmp.departmentName || 'Unassigned'}
                                    </div>
                                </div>

                                <div className="h-field">
                                    <label className="h-label">
                                        <span>Department <span style={{ color: 'var(--status-failed)' }}>*</span></span>
                                    </label>
                                    <SearchableSelect
                                        value={selectedDeptId}
                                        onChange={val => {
                                            setSelectedDeptId(val);
                                            setSelectedPosId('');
                                        }}
                                        placeholder="Select a department"
                                        searchPlaceholder="Search departments..."
                                        options={departments.filter(d => d.isActive).map(d => ({ value: d.id, label: d.name }))}
                                        width="100%"
                                    />
                                </div>

                                <div className="h-field">
                                    <label className="h-label">Job Position (Optional)</label>
                                    <SearchableSelect
                                        value={selectedPosId}
                                        onChange={val => setSelectedPosId(val)}
                                        disabled={!selectedDeptId}
                                        placeholder={selectedDeptId ? 'Select job position' : 'Select department first'}
                                        searchPlaceholder="Search positions..."
                                        options={targetPositions.map(p => ({ value: p.id, label: p.name }))}
                                        width="100%"
                                    />
                                </div>

                                {selectedDeptId && (
                                    <div className="h-validation-banner">
                                        <CheckCircle2 size={15} />
                                        <span>Validated: Department selection is valid and ready to save.</span>
                                    </div>
                                )}

                                {apiErr && (
                                    <div className="transfer-error">
                                        <AlertCircle size={14} />
                                        <span>{apiErr}</span>
                                    </div>
                                )}

                                <button
                                    className="btn btn-primary"
                                    style={{ marginTop: 6 }}
                                    onClick={handleValidate}
                                    disabled={!selectedDeptId || submitting}
                                >
                                    {submitting ? <Loader2 size={15} className="fm-spin" /> : <Check size={15} />}
                                    {submitting ? 'Updating...' : 'Assign to Department'}
                                </button>
                            </>
                        ) : (
                            <div style={{ padding: 36, textAlign: 'center', color: 'var(--text-secondary)', background: 'var(--bg-input)', borderRadius: 8 }}>
                                <UserCircle2 size={32} style={{ opacity: 0.3, marginBottom: 8 }} />
                                <div style={{ fontSize: 13, fontWeight: 600 }}>Select employee account</div>
                                <div style={{ fontSize: 11, marginTop: 2 }}>Choose an employee from the left panel to assign department.</div>
                            </div>
                        )}
                    </div>
                </div>
            </FormModal>

            {/* Confirmation Modal */}
            <ConfirmationModal
                isOpen={confirmModal}
                variant="info"
                title="Confirm Department Assignment"
                description={
                    selectedEmp && selectedDeptId ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                            <div>Assign <strong>{buildName(selectedEmp)}</strong> (#{selectedEmp.employeeNumber})?</div>
                            <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                                Target Department: <strong>{departments.find(d => d.id === selectedDeptId)?.name}</strong>
                            </div>
                            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
                                The employee's record and department roster will update immediately. An Audit Log entry will be recorded.
                            </div>
                        </div>
                    ) : ''
                }
                confirmLabel="Confirm Assignment"
                isLoading={submitting}
                onConfirm={doAssign}
                onCancel={() => setConfirmModal(false)}
            />

            {/* Success Modal */}
            {successModal && (
                <FormModal
                    isOpen={true}
                    onClose={() => { setSuccessModal(false); onClose(); }}
                    title="Department Assignment Updated"
                    subtitle="Department roster and Audit Log recorded"
                    size="sm"
                >
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: 10, padding: '12px 14px', marginBottom: 16, fontSize: 13, color: '#065f46' }}>
                        <CheckCircle2 size={18} style={{ flexShrink: 0, marginTop: 2 }} />
                        <div>{successMsg}</div>
                    </div>
                    <button className="btn btn-primary" style={{ width: '100%' }} onClick={() => { setSuccessModal(false); onClose(); }}>
                        Done
                    </button>
                </FormModal>
            )}
        </>
    );
}

// ─── Departments Table & Management View ──────────────────────────────────────

function DepartmentsView({ departments, employees, positions, onRefresh, onDepartmentsChanged, onPositionsChanged }: {
    departments: DeptDTO[]; employees: EmployeeDTO[]; positions: PosDTO[];
    /** Full reload, for flows that move employees between departments. */
    onRefresh: () => void;
    /** Re-fetches only the department list. */
    onDepartmentsChanged: () => void;
    /** Re-fetches only the position list (positions show their department's name). */
    onPositionsChanged: () => void;
}) {
    const { success, error } = useToast();
    const [search, setSearch] = useState('');
    const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
    const [selectedDeptId, setSelectedDeptId] = useState<string>('');
    const [expandedDeptIds, setExpandedDeptIds] = useState<Set<string>>(() => new Set());
    const [detailTab, setDetailTab] = useState<'overview' | 'employees' | 'positions'>('overview');
    const [membersPage, setMembersPage] = useState(1);
    const [showForm, setShowForm] = useState(false);
    const [editing, setEditing] = useState<DeptDTO | null>(null);
    const [formName, setFormName] = useState('');
    const [formDesc, setFormDesc] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [apiErr, setApiErr] = useState('');
    const [confirm, setConfirm] = useState<ConfirmState>(CONFIRM_CLOSED);
    const { confirmLoading, runGuarded } = useGuardedConfirm();
    const [viewDept, setViewDept] = useState<DeptDTO | null>(null);
    const [showAssignModal, setShowAssignModal] = useState(false);

    const filtered = departments.filter(d => {
        const matchesStatus = statusFilter === 'all' || (statusFilter === 'active' ? d.isActive : !d.isActive);
        if (!matchesStatus) return false;
        if (!search) return true;
        const q = search.toLowerCase();
        return d.name.toLowerCase().includes(q) || (d.description || '').toLowerCase().includes(q);
    });
    const activeDepts = departments.filter(d => d.isActive).length;
    const inactiveDepts = departments.length - activeDepts;
    const activePositionCount = positions.filter(p => p.isActive).length;
    const selectedDept = filtered.find(d => d.id === selectedDeptId) ?? filtered[0] ?? null;

    const toggleExpandDept = (id: string) => {
        setExpandedDeptIds(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };

    const openCreate = () => { setEditing(null); setFormName(''); setFormDesc(''); setApiErr(''); setShowForm(true); };
    const openEdit = (d: DeptDTO) => { setEditing(d); setFormName(d.name); setFormDesc(d.description || ''); setApiErr(''); setShowForm(true); };

    const handleSubmit = async () => {
        const name = formName.trim();
        if (!name) { setApiErr('Department name is required.'); return; }
        setSubmitting(true); setApiErr('');
        try {
            if (editing) {
                await api.put(`/api/Department/${editing.id}`, { name, description: formDesc.trim() || null });
            } else {
                await api.post('/api/Department', { name, description: formDesc.trim() || null });
            }
            success(editing ? 'Department grouping updated.' : 'Department grouping created.');
            setShowForm(false);
            onDepartmentsChanged();
            // A rename changes the department name shown on each of its positions.
            if (editing && editing.name !== name) onPositionsChanged();
        } catch (err: any) {
            setApiErr(err.response?.data?.message || err.response?.data?.Message || 'Failed to save department.');
        } finally {
            setSubmitting(false);
        }
    };

    const handleDelete = (d: DeptDTO) => {
        if (d.userCount > 0) {
            setConfirm({
                isOpen: true, variant: 'warning', title: 'Cannot Deactivate',
                description: <>Transfer or reassign users out of <strong>{d.name}</strong> first before deactivating.</>,
                confirmLabel: 'Okay', onConfirm: () => setConfirm(CONFIRM_CLOSED),
            });
            return;
        }
        setConfirm({
            isOpen: true, variant: 'danger', title: 'Deactivate Department?',
            description: <>Are you sure you want to deactivate <strong>{d.name}</strong>?</>,
            confirmLabel: 'Deactivate',
            onConfirm: () => runGuarded(async () => {
                try {
                    await api.delete(`/api/Department/${d.id}`);
                    success('Department deactivated.');
                    setConfirm(CONFIRM_CLOSED);
                    onDepartmentsChanged();
                } catch (err: any) {
                    error(err.response?.data?.message || err.response?.data?.Message || 'Failed.');
                    setConfirm(CONFIRM_CLOSED);
                }
            }),
        });
    };

    const handleReactivate = (d: DeptDTO) => {
        setConfirm({
            isOpen: true, variant: 'success', title: 'Reactivate Department?',
            description: <>Reactivate <strong>{d.name}</strong>? It becomes available again for assignments and new job positions.</>,
            confirmLabel: 'Reactivate',
            onConfirm: () => runGuarded(async () => {
                try {
                    await api.patch(`/api/Department/${d.id}/activate`);
                    success('Department reactivated.');
                    setConfirm(CONFIRM_CLOSED);
                    onDepartmentsChanged();
                } catch (err: any) {
                    error(err.response?.data?.message || err.response?.data?.Message || 'Failed to reactivate department.');
                    setConfirm(CONFIRM_CLOSED);
                }
            }),
        });
    };

    const deptMembers = (deptId: string) => employees.filter(e => e.departmentId === deptId && e.isActive && !e.isDeactivated);
    const totalActiveEmps = employees.filter(e => e.isActive && !e.isDeactivated).length;
    const selectedMembers = selectedDept ? deptMembers(selectedDept.id) : [];
    const selectedPositions = selectedDept ? positions.filter(p => p.departmentId === selectedDept.id) : [];
    const MEMBERS_PER_PAGE = 5;
    const membersTotalPages = Math.max(1, Math.ceil(selectedMembers.length / MEMBERS_PER_PAGE));
    const safeMembersPage = Math.min(membersPage, membersTotalPages);
    const pagedMembers = selectedMembers.slice((safeMembersPage - 1) * MEMBERS_PER_PAGE, safeMembersPage * MEMBERS_PER_PAGE);

    return (
        <div className="org-content">
            <div className="org-stats-grid">
                <StatusCard icon={<Building2 size={18} />} label="Total Departments" value={departments.length} subtext="Corporate units" variant="teal" />
                <StatusCard icon={<CheckCircle2 size={18} />} label="Active Departments" value={activeDepts} subtext={inactiveDepts > 0 ? `${inactiveDepts} deactivated` : 'Currently operational'} variant="success" />
                <StatusCard icon={<Users size={18} />} label="Total Employees" value={totalActiveEmps} subtext="Assigned personnel" variant="info" />
                <StatusCard icon={<Briefcase size={18} />} label="Total Positions" value={activePositionCount} subtext="Active, across departments" variant="warning" />
            </div>

            <div className="org-split-layout">
                {/* Left Department Tree List */}
                <aside className="org-tree-panel">
                    <div className="org-tree-header">
                        <h3 className="org-tree-title"><Layers size={14} /> Department List</h3>
                        <button type="button" className="org-action-btn org-action-btn--primary" style={{ height: 26, fontSize: 11, padding: '0 9px' }} onClick={openCreate}>
                            <Plus size={12} /> Add Dept
                        </button>
                    </div>

                    <div style={{ display: 'flex', gap: 6 }}>
                        <div className="org-tree-search" style={{ flex: 1 }}>
                            <Search size={13} className="org-tree-search__icon" />
                            <input
                                type="text"
                                className="org-tree-search__input"
                                placeholder="Search department..."
                                value={search}
                                onChange={e => setSearch(e.target.value)}
                            />
                        </div>
                        <select
                            value={statusFilter}
                            onChange={e => setStatusFilter(e.target.value as any)}
                            aria-label="Filter departments by status"
                            data-testid="departments-status-filter"
                            style={{ height: 32, borderRadius: 8, border: '1px solid var(--border, #e2e8f0)', background: '#f8fafc', fontSize: 11, fontWeight: 600, padding: '0 6px', color: 'var(--text-primary)' }}
                        >
                            <option value="all">All ({departments.length})</option>
                            <option value="active">Active ({activeDepts})</option>
                            <option value="inactive">Deactivated ({inactiveDepts})</option>
                        </select>
                    </div>

                    <div className="org-tree-list">
                        {filtered.length === 0 ? (
                            <div style={{ padding: '24px 12px', textAlign: 'center', fontSize: 12, color: 'var(--text-secondary)' }}>
                                No departments found.
                            </div>
                        ) : filtered.map(d => {
                            const members = deptMembers(d.id);
                            const isSelected = selectedDept?.id === d.id;
                            const isExpanded = expandedDeptIds.has(d.id) || !!search;
                            return (
                                <div key={d.id}>
                                    <div className="org-tree-dept-row">
                                        <button type="button" className="org-tree-expand-btn" onClick={() => toggleExpandDept(d.id)} aria-label={`Toggle ${d.name}`}>
                                            {members.length > 0 ? (isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />) : <span style={{ width: 13 }} />}
                                        </button>
                                        <button
                                            type="button"
                                            className={`org-tree-dept-btn${isSelected ? ' active' : ''}`}
                                            onClick={() => { setSelectedDeptId(d.id); setMembersPage(1); }}
                                        >
                                            <span className="org-tree-label">
                                                <Building2 size={13} style={{ color: d.isActive ? '#00A99D' : '#94a3b8', flexShrink: 0 }} />
                                                <span>{d.name}</span>
                                            </span>
                                            <span className="org-tree-count">{members.length}</span>
                                        </button>
                                    </div>
                                    {isExpanded && members.length > 0 && (
                                        <div className="org-tree-member-list">
                                            {members.map(m => {
                                                const role = toDisplayRole(m.role);
                                                const initials = `${m.firstName?.[0] ?? ''}${m.lastName?.[0] ?? ''}`.toUpperCase() || '?';
                                                return (
                                                    <div key={m.id} className="org-tree-member-btn" style={{ cursor: 'default' }}>
                                                        <span className="org-tree-label">
                                                            <span className="org-tree-member-avatar">{initials}</span>
                                                            <span>{buildName(m)}</span>
                                                        </span>
                                                        <span className="org-tree-member-role">{role}</span>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </aside>

                {/* Right Department Detail Panel */}
                <div className="org-chart-panel">
                    {!selectedDept ? (
                        <div style={{ padding: '48px 20px', textAlign: 'center', color: 'var(--text-secondary)', fontSize: 12.5 }}>
                            Select a department from the list to view its summary and members.
                        </div>
                    ) : (
                        <>
                            <div className="org-chart-panel-header">
                                <div className="org-chart-panel-title-wrap">
                                    <div className="org-chart-panel-icon" style={{ background: '#e6faf8', color: '#00A99D' }}>
                                        <Building2 size={17} />
                                    </div>
                                    <div>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                            <h3 className="org-chart-panel-title">{selectedDept.name}</h3>
                                            <StatusBadge status={selectedDept.isActive ? 'Active' : 'Inactive'} size="sm" />
                                        </div>
                                        <p className="org-chart-panel-sub">{selectedDept.description || 'Department grouping & operational roster.'}</p>
                                    </div>
                                </div>
                                <div className="org-chart-panel-actions">
                                    {selectedDept.isActive ? (
                                        <>
                                            <button type="button" className="org-action-btn" onClick={() => openEdit(selectedDept)}>
                                                <Pencil size={12} /> Edit
                                            </button>
                                            <button type="button" className="org-action-btn" onClick={() => setViewDept(selectedDept)}>
                                                <Eye size={12} /> Roster
                                            </button>
                                            <button type="button" className="org-action-btn org-action-btn--primary" onClick={() => setShowAssignModal(true)}>
                                                <UserPlus size={12} /> Assign
                                            </button>
                                            <button type="button" className="org-action-btn" style={{ color: '#dc2626', borderColor: '#fecaca', background: '#fef2f2' }} onClick={() => handleDelete(selectedDept)} title="Deactivate department">
                                                <Trash2 size={12} />
                                            </button>
                                        </>
                                    ) : (
                                        <>
                                            <button type="button" className="org-action-btn" onClick={() => setViewDept(selectedDept)}>
                                                <Eye size={12} /> Roster
                                            </button>
                                            <button type="button" className="org-action-btn org-action-btn--primary" onClick={() => handleReactivate(selectedDept)} data-testid="department-reactivate-btn">
                                                <RotateCcw size={12} /> Reactivate
                                            </button>
                                        </>
                                    )}
                                </div>
                            </div>

                            {/* Inner Detail Tabs */}
                            <div style={{ display: 'flex', gap: 14, borderBottom: '1px solid var(--border, #E9EDF7)' }}>
                                {[
                                    { key: 'overview', label: 'Overview' },
                                    { key: 'employees', label: `Employees (${selectedMembers.length})` },
                                    { key: 'positions', label: `Positions (${selectedPositions.length})` },
                                ].map(t => (
                                    <button
                                        key={t.key}
                                        type="button"
                                        onClick={() => setDetailTab(t.key as any)}
                                        style={{
                                            padding: '6px 2px 8px',
                                            border: 'none',
                                            borderBottom: detailTab === t.key ? '2px solid var(--primary, #00A99D)' : '2px solid transparent',
                                            marginBottom: -1,
                                            background: 'transparent',
                                            fontSize: 12,
                                            fontWeight: 600,
                                            color: detailTab === t.key ? 'var(--primary, #00A99D)' : 'var(--text-secondary)',
                                            cursor: 'pointer',
                                        }}
                                    >
                                        {t.label}
                                    </button>
                                ))}
                            </div>

                            {detailTab === 'overview' && (
                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
                                    <div style={{ padding: '10px 12px', borderRadius: 9, border: '1px solid var(--border, #E9EDF7)', background: 'linear-gradient(135deg, #f0fdfa 0%, #ffffff 100%)' }}>
                                        <div style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-secondary)' }}>Total Members</div>
                                        <div style={{ fontSize: 18, fontWeight: 800, color: 'var(--navy, #1A2238)' }}>{selectedMembers.length}</div>
                                    </div>
                                    <div style={{ padding: '10px 12px', borderRadius: 9, border: '1px solid var(--border, #E9EDF7)', background: '#fcfdff' }}>
                                        <div style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-secondary)' }}>Positions</div>
                                        <div style={{ fontSize: 18, fontWeight: 800, color: 'var(--navy, #1A2238)' }}>{selectedPositions.length}</div>
                                    </div>
                                    <div style={{ padding: '10px 12px', borderRadius: 9, border: '1px solid var(--border, #E9EDF7)', background: '#fcfdff' }}>
                                        <div style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-secondary)' }}>Status</div>
                                        <div style={{ fontSize: 14, fontWeight: 700, color: selectedDept.isActive ? '#059669' : '#d97706', marginTop: 3 }}>
                                            {selectedDept.isActive ? 'Operational' : 'Inactive'}
                                        </div>
                                    </div>
                                </div>
                            )}

                            {(detailTab === 'overview' || detailTab === 'employees') && (
                                <div className="org-list-table-wrap">
                                    <table className="org-list-table">
                                        <thead>
                                            <tr>
                                                <th>Member</th>
                                                <th>Role</th>
                                                <th>Job Position</th>
                                                <th>Status</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {pagedMembers.length === 0 ? (
                                                <tr>
                                                    <td colSpan={4} style={{ textAlign: 'center', padding: 20, color: 'var(--text-secondary)' }}>
                                                        No employees assigned to this department yet.
                                                    </td>
                                                </tr>
                                            ) : pagedMembers.map(m => {
                                                const role = toDisplayRole(m.role);
                                                const initials = `${m.firstName?.[0] ?? ''}${m.lastName?.[0] ?? ''}`.toUpperCase() || '?';
                                                const roleColor = ROLE_COLORS[role] || '#64748b';
                                                return (
                                                    <tr key={m.id} style={{ cursor: 'default' }}>
                                                        <td>
                                                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                                                <div className="org-directory-avatar">{initials}</div>
                                                                <div>
                                                                    <div style={{ fontWeight: 700, fontSize: 12 }}>{buildName(m)}</div>
                                                                    <div style={{ fontSize: 10, color: 'var(--text-secondary)' }}>#{m.employeeNumber}</div>
                                                                </div>
                                                            </div>
                                                        </td>
                                                        <td>
                                                            <span style={{ fontSize: 10.5, fontWeight: 700, color: roleColor, background: `${roleColor}15`, padding: '2px 7px', borderRadius: 999 }}>
                                                                {role}
                                                            </span>
                                                        </td>
                                                        <td style={{ fontSize: 11.5 }}>{m.jobPositionName || '—'}</td>
                                                        <td><StatusBadge status={m.isActive ? 'Active' : 'Inactive'} size="sm" /></td>
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                    {selectedMembers.length > MEMBERS_PER_PAGE && (
                                        <div className="org-list-pager">
                                            <span>
                                                Showing {(safeMembersPage - 1) * MEMBERS_PER_PAGE + 1}–{Math.min(safeMembersPage * MEMBERS_PER_PAGE, selectedMembers.length)} of {selectedMembers.length}
                                            </span>
                                            <div className="org-list-pager-btns">
                                                <button type="button" className="org-list-pager-btn" disabled={safeMembersPage <= 1} onClick={() => setMembersPage(safeMembersPage - 1)}>‹</button>
                                                <span className="org-list-pager-btn active">{safeMembersPage}</span>
                                                <button type="button" className="org-list-pager-btn" disabled={safeMembersPage >= membersTotalPages} onClick={() => setMembersPage(safeMembersPage + 1)}>›</button>
                                            </div>
                                        </div>
                                    )}
                                </div>
                            )}

                            {detailTab === 'positions' && (
                                selectedPositions.length === 0 ? (
                                    <div style={{ padding: '24px 16px', textAlign: 'center', color: 'var(--text-secondary)', fontSize: 12 }}>
                                        No job positions defined for this department.
                                    </div>
                                ) : (
                                    <div className="org-list-table-wrap">
                                        <table className="org-list-table">
                                            <thead>
                                                <tr>
                                                    <th>Position</th>
                                                    <th>Status</th>
                                                    <th style={{ textAlign: 'center' }}>Assigned</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {selectedPositions.map(p => (
                                                    <tr key={p.id} style={{ cursor: 'default' }}>
                                                        <td style={{ fontWeight: 600, fontSize: 12 }}>{p.name}</td>
                                                        <td><StatusBadge status={p.isActive ? 'Active' : 'Inactive'} size="sm" /></td>
                                                        <td style={{ textAlign: 'center', fontWeight: 600 }}>{p.userCount}</td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                )
                            )}
                        </>
                    )}
                </div>
            </div>

            {viewDept && (
                <ViewMembersModal isOpen={true} onClose={() => setViewDept(null)}
                    title={`${viewDept.name} — Department Roster`} icon={<Building2 size={24} />}
                    members={deptMembers(viewDept.id)} />
            )}

            {showAssignModal && (
                <DepartmentAssignmentModal
                    isOpen={true}
                    onClose={() => setShowAssignModal(false)}
                    employees={employees}
                    departments={departments}
                    positions={positions}
                    onAssigned={onRefresh}
                    initialDepartment={selectedDept}
                />
            )}

            {showForm && (
                <FormModal isOpen={true} onClose={() => setShowForm(false)} title={editing ? 'Edit Department Grouping' : 'New Department Grouping'}
                    subtitle={editing ? 'Update department grouping details.' : 'Create a department grouping.'}
                    apiError={apiErr} onSubmit={handleSubmit} isSubmitting={submitting} submitLabel={editing ? 'Save Changes' : 'Create Department'} size="sm">
                    <div className="fm-field">
                        <label className="fm-label">Department Name <span style={{ color: 'var(--status-failed)' }}>*</span></label>
                        <input className="fm-input" value={formName} onChange={e => setFormName(e.target.value)} placeholder="e.g. Forwarding Team" maxLength={100} />
                    </div>
                    <div className="fm-field">
                        <label className="fm-label">Description</label>
                        <textarea className="fm-input" value={formDesc} onChange={e => setFormDesc(e.target.value)} placeholder="Optional description" maxLength={500} rows={3} style={{ resize: 'vertical' }} />
                    </div>
                </FormModal>
            )}

            <ConfirmationModal {...confirm} isLoading={confirmLoading} onCancel={() => { if (!confirmLoading) setConfirm(CONFIRM_CLOSED); }} />
        </div>
    );
}

// ─── Positions Table ──────────────────────────────────────────────────────────

function PositionsView({ positions, departments, employees, onPositionsChanged }: {
    positions: PosDTO[]; departments: DeptDTO[]; employees: EmployeeDTO[];
    /** Re-fetches only the position list. */
    onPositionsChanged: () => void;
}) {
    const { success, error } = useToast();
    const [search, setSearch] = useState('');
    const [page, setPage] = useState(1);
    const [filterDept, setFilterDept] = useState('');
    const [statusFilter, setStatusFilter] = useState<'active' | 'deactivated'>('active');
    const [showForm, setShowForm] = useState(false);
    const [editing, setEditing] = useState<PosDTO | null>(null);
    const [formName, setFormName] = useState('');
    const [formDeptId, setFormDeptId] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [apiErr, setApiErr] = useState('');
    const [confirm, setConfirm] = useState<ConfirmState>(CONFIRM_CLOSED);
    const { confirmLoading, runGuarded } = useGuardedConfirm();
    const [viewPos, setViewPos] = useState<PosDTO | null>(null);

    const showingDeactivated = statusFilter === 'deactivated';
    const filtered = positions.filter(p => {
        if (p.isActive === showingDeactivated) return false;
        if (filterDept && p.departmentId !== filterDept) return false;
        if (!search) return true;
        const q = search.toLowerCase();
        return p.name.toLowerCase().includes(q) || (p.departmentName || '').toLowerCase().includes(q);
    });
    const paged = filtered.slice((page - 1) * PER_PAGE, page * PER_PAGE);
    const totalPages = Math.ceil(filtered.length / PER_PAGE) || 1;
    const activePositions = positions.filter(p => p.isActive).length;
    const inactivePositions = positions.length - activePositions;
    const activeDepartments = departments.filter(d => d.isActive);

    const openCreate = () => { setEditing(null); setFormName(''); setFormDeptId(''); setApiErr(''); setShowForm(true); };
    const openEdit = (p: PosDTO) => { setEditing(p); setFormName(p.name); setFormDeptId(p.departmentId); setApiErr(''); setShowForm(true); };

    const handleSubmit = async () => {
        if (!formName.trim() || !formDeptId) { setApiErr('Name and department are required.'); return; }
        setSubmitting(true); setApiErr('');
        try {
            if (editing) {
                await api.put(`/api/job-positions/${editing.id}`, { name: formName.trim(), departmentId: formDeptId });
            } else {
                await api.post('/api/job-positions', { name: formName.trim(), departmentId: formDeptId });
            }
            success(editing ? 'Position updated.' : 'Position created.');
            setShowForm(false);
            onPositionsChanged();
        } catch (err: any) {
            setApiErr(err.response?.data?.message || err.response?.data?.Message || 'Failed to save position.');
        } finally {
            setSubmitting(false);
        }
    };

    const handleDelete = (p: PosDTO) => {
        if (p.userCount > 0) {
            setConfirm({
                isOpen: true, variant: 'warning', title: 'Cannot Delete',
                description: <>Transfer users out of <strong>{p.name}</strong> first before deactivating.</>,
                confirmLabel: 'Okay', onConfirm: () => setConfirm(CONFIRM_CLOSED),
            });
            return;
        }
        setConfirm({
            isOpen: true, variant: 'danger', title: 'Deactivate Position?',
            description: <>Are you sure you want to deactivate <strong>{p.name}</strong>?</>,
            confirmLabel: 'Deactivate',
            onConfirm: () => runGuarded(async () => {
                try {
                    await api.delete(`/api/job-positions/${p.id}`);
                    success('Position deactivated.');
                    setConfirm(CONFIRM_CLOSED);
                    onPositionsChanged();
                } catch (err: any) {
                    error(err.response?.data?.message || err.response?.data?.Message || 'Failed.');
                    setConfirm(CONFIRM_CLOSED);
                }
            }),
        });
    };

    const handleReactivate = (p: PosDTO) => {
        setConfirm({
            isOpen: true, variant: 'success', title: 'Reactivate Position?',
            description: <>Reactivate <strong>{p.name}</strong>{p.departmentName ? <> in <strong>{p.departmentName}</strong></> : null}? It becomes available again for employee assignments.</>,
            confirmLabel: 'Reactivate',
            onConfirm: () => runGuarded(async () => {
                try {
                    await api.patch(`/api/job-positions/${p.id}/activate`);
                    success('Position reactivated.');
                    setConfirm(CONFIRM_CLOSED);
                    onPositionsChanged();
                } catch (err: any) {
                    // e.g. the parent department is inactive, or an active position already uses this name.
                    error(err.response?.data?.message || err.response?.data?.Message || 'Failed to reactivate position.');
                    setConfirm(CONFIRM_CLOSED);
                }
            }),
        });
    };

    const posMembers = (posId: string) => employees.filter(e => e.jobPositionId === posId && e.isActive && !e.isDeactivated);

    return (
        <div className="org-content">
            <div className="org-stats-grid">
                <StatusCard icon={<Briefcase size={18} />} label="Total Positions" value={positions.length} subtext="Across all departments" variant='teal' />
                <StatusCard icon={<CheckCircle2 size={18} />} label="Active" value={activePositions} subtext="Currently operational" variant="success" />
                <StatusCard icon={<XCircle size={18} />} label="Inactive" value={inactivePositions} subtext="Deactivated" variant="warning" />
                <StatusCard icon={<Building2 size={18} />} label="Departments" value={activeDepartments.length} subtext="Active" variant='teal' />
            </div>

            <DataTable
                title={showingDeactivated ? 'Deactivated Job Positions' : 'Job Positions'} totalResults={filtered.length}
                searchQuery={search} setSearchQuery={v => { setSearch(v); setPage(1); }}
                searchPlaceholder="Search by name or department…"
                headers={['Position', 'Department', 'Status', 'Users', 'Actions']}
                loading={false}
                emptyMessage={showingDeactivated ? 'No deactivated positions found.' : 'No active positions found.'}
                emptyIcon={<Briefcase size={20} />}
                actionButton={{ label: 'Add Position', icon: <Plus size={14} />, onClick: openCreate }}
                currentPage={page} totalPages={totalPages} onPageChange={setPage}
                filterElements={
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <SearchableSelect
                            value={filterDept}
                            onChange={val => { setFilterDept(val); setPage(1); }}
                            placeholder="All Departments"
                            searchPlaceholder="Search departments..."
                            // Deactivated positions can belong to deactivated departments, so list every department there.
                            options={(showingDeactivated ? departments : activeDepartments).map(d => ({ value: d.id, label: d.name }))}
                            width={180}
                        />
                        <button
                            type="button"
                            className={`btn ${showingDeactivated ? 'btn-primary' : 'btn-outline'}`}
                            onClick={() => {
                                const next = showingDeactivated ? 'active' : 'deactivated';
                                if (next === 'active' && filterDept && !activeDepartments.some(d => d.id === filterDept)) setFilterDept('');
                                setStatusFilter(next);
                                setPage(1);
                            }}
                            aria-pressed={showingDeactivated}
                            aria-label={showingDeactivated ? 'Show active positions' : 'Show deactivated positions'}
                            data-testid="positions-show-deactivated-btn"
                            style={{ height: 34, display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, whiteSpace: 'nowrap' }}
                        >
                            {showingDeactivated ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
                            <span>{showingDeactivated ? `Show Active (${activePositions})` : `Show Deactivated (${inactivePositions})`}</span>
                        </button>
                    </div>
                }
            >
                {paged.map(p => (
                    <tr key={p.id}>
                        <td>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer' }} onClick={() => setViewPos(p)}>
                                <div style={{ width: 32, height: 32, borderRadius: 8, background: '#fff3db', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                                    <Briefcase size={15} color="#FFB547" />
                                </div>
                                <div>
                                    <div style={{ fontSize: 13, fontWeight: 600 }}>{p.name}</div>
                                </div>
                            </div>
                        </td>
                        <td><span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{p.departmentName || '—'}</span></td>
                        <td><StatusBadge status={p.isActive ? 'Active' : 'Inactive'} /></td>
                        <td><span style={{ fontWeight: 500, fontSize: 13 }}>{p.userCount}</span></td>
                        <td>
                            <ActionsDropdown actions={p.isActive ? [
                                { label: 'View Members', icon: <Eye size={13} />, onClick: () => setViewPos(p) },
                                { label: 'Edit', icon: <Pencil size={13} />, onClick: () => openEdit(p) },
                                { label: 'Deactivate', icon: <Trash2 size={13} />, onClick: () => handleDelete(p), variant: 'danger' },
                            ] : [
                                { label: 'View Members', icon: <Eye size={13} />, onClick: () => setViewPos(p) },
                                { label: 'Reactivate', icon: <RotateCcw size={13} />, onClick: () => handleReactivate(p) },
                            ]} />
                        </td>
                    </tr>
                ))}
            </DataTable>

            {viewPos && (
                <ViewMembersModal isOpen={true} onClose={() => setViewPos(null)}
                    title={`${viewPos.name} - Members`} icon={<Briefcase size={24} />}
                    members={posMembers(viewPos.id)} />
            )}

            {showForm && (
                <FormModal isOpen={true} onClose={() => setShowForm(false)} title={editing ? 'Edit Position' : 'New Position'}
                    subtitle={editing ? 'Update position details.' : 'Create a new job position.'}
                    apiError={apiErr} onSubmit={handleSubmit} isSubmitting={submitting} submitLabel={editing ? 'Save Changes' : 'Create Position'} size="sm">
                    <div className="fm-field">
                        <label className="fm-label">Position Name <span style={{ color: 'var(--status-failed)' }}>*</span></label>
                        <input className="fm-input" value={formName} onChange={e => setFormName(e.target.value)} placeholder="e.g. Operational Admin" maxLength={100} />
                    </div>
                    <div className="fm-field">
                        <label className="fm-label">Department <span style={{ color: 'var(--status-failed)' }}>*</span></label>
                        <SearchableSelect
                            value={formDeptId}
                            onChange={val => setFormDeptId(val)}
                            placeholder="Select department"
                            searchPlaceholder="Search departments..."
                            options={activeDepartments.map(d => ({ value: d.id, label: d.name }))}
                            width="100%"
                        />
                    </div>
                </FormModal>
            )}

            <ConfirmationModal {...confirm} isLoading={confirmLoading} onCancel={() => { if (!confirmLoading) setConfirm(CONFIRM_CLOSED); }} />
        </div>
    );
}

// ─── Transfers Sub-Tab ────────────────────────────────────────────────────────

function TransfersView({ employees, departments, positions, onRefresh }: {
    employees: EmployeeDTO[]; departments: DeptDTO[]; positions: PosDTO[]; onRefresh: () => void;
}) {
    const { success, error } = useToast();
    const [search, setSearch] = useState('');
    const [selectedEmp, setSelectedEmp] = useState<EmployeeDTO | null>(null);
    const [targetDeptId, setTargetDeptId] = useState('');
    const [targetPosId, setTargetPosId] = useState('');
    const [effectiveDate, setEffectiveDate] = useState(() => new Date().toISOString().split('T')[0]);
    const [isConfirmed, setIsConfirmed] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [apiErr, setApiErr] = useState('');
    const [confirmTransfer, setConfirmTransfer] = useState(false);
    const [showSuccess, setShowSuccess] = useState(false);
    const [successMsg, setSuccessMsg] = useState('');

    const activeEmps = employees.filter(e => e.isActive && !e.isDeactivated);
    const filteredEmps = search
        ? activeEmps.filter(e => {
            const name = buildName(e).toLowerCase();
            const num = e.employeeNumber.toLowerCase();
            const q = search.toLowerCase();
            return name.includes(q) || num.includes(q) || e.email.toLowerCase().includes(q);
        })
        : activeEmps.slice(0, 20);

    const targetPositions = targetDeptId
        ? positions.filter(p => p.departmentId === targetDeptId && p.isActive)
        : [];

    const resetForm = () => {
        setSelectedEmp(null);
        setTargetDeptId('');
        setTargetPosId('');
        setEffectiveDate(new Date().toISOString().split('T')[0]);
        setIsConfirmed(false);
        setApiErr('');
        setConfirmTransfer(false);
    };

    const [transferGatePw, setTransferGatePw] = useState('');
    const [showTransferGatePw, setShowTransferGatePw] = useState(false);
    const [transferGateErr, setTransferGateErr] = useState('');

    const handleTransfer = () => {
        if (!selectedEmp) {
            setApiErr('Please search for and select an employee account from the database.');
            return;
        }
        if (!targetDeptId) {
            setApiErr('Please select a destination department/team.');
            return;
        }
        if (!effectiveDate) {
            setApiErr('Effective Date of Transfer is required.');
            return;
        }
        if (!isConfirmed) {
            setApiErr('Please check the confirmation checkbox to authorize the transfer.');
            return;
        }
        setApiErr('');
        setTransferGatePw('');
        setTransferGateErr('');
        setShowTransferGatePw(false);
        setConfirmTransfer(true);
    };

    const doTransfer = async () => {
        setSubmitting(true);
        setTransferGateErr('');
        setApiErr('');
        try {
            await verifyUserPassword(transferGatePw);
        } catch (err: any) {
            setTransferGateErr(err.response?.data?.message || err.message || 'Incorrect password. Please try again.');
            setSubmitting(false);
            return;
        }
        try {
            await api.post(`/api/Transfer/${selectedEmp!.id}`, {
                newDepartmentId: targetDeptId,
                newJobPositionId: targetPosId || null,
                effectiveDate: effectiveDate,
                confirmed: true
            });

            const deptName = departments.find(d => d.id === targetDeptId)?.name || '';
            const posName = positions.find(p => p.id === targetPosId)?.name || 'Default Position';
            const empName = buildName(selectedEmp!);

            success('Employee transferred successfully.');
            setSuccessMsg(`Employee ${empName} (#${selectedEmp!.employeeNumber}) successfully transferred to ${deptName} (${posName}). Effective date: ${effectiveDate}. Task visibility and assignment scope updated. Transaction recorded in Audit Log.`);
            setShowSuccess(true);
            resetForm();
            onRefresh();
        } catch (err: any) {
            setApiErr(err.response?.data?.message || err.response?.data?.Message || 'Transfer failed.');
            setConfirmTransfer(false);
        } finally {
            setSubmitting(false);
        }
    };

    const targetDept = departments.find(d => d.id === targetDeptId);
    const targetPos = positions.find(p => p.id === targetPosId);
    const currentDeptName = selectedEmp?.departmentName || 'Unassigned';

    return (
        <div className="org-content">
            <DefinedDepartmentsBanner />

            <div className="transfer-layout">
                {/* Panel 1: Search and Select Employee (Step 3 & 4) */}
                <div className="transfer-panel">
                    <h4 className="transfer-panel-title" style={{ margin: 0, fontSize: 13.5 }}>
                        <Search size={14} color="var(--primary)" />
                        Search Employee
                    </h4>
                    <div className="org-tree-search">
                        <Search size={13} className="org-tree-search__icon" />
                        <input
                            type="text"
                            className="org-tree-search__input"
                            value={search}
                            onChange={e => setSearch(e.target.value)}
                            placeholder="Search by Employee ID, Name, or Email..."
                        />
                    </div>
                    <div className="employee-select-list" style={{ maxHeight: 340 }}>
                        {filteredEmps.length === 0 ? (
                            <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-secondary)', fontSize: 13 }}>
                                No active employees found in database.
                            </div>
                        ) : filteredEmps.map(e => (
                            <div
                                key={e.id}
                                className={`employee-select-item${selectedEmp?.id === e.id ? ' selected' : ''}`}
                                onClick={() => {
                                    setSelectedEmp(e);
                                    setTargetDeptId('');
                                    setTargetPosId('');
                                    setIsConfirmed(false);
                                    setApiErr('');
                                }}
                            >
                                <div>
                                    <div className="esi-name">{buildName(e)}</div>
                                    <div className="esi-detail">ID: #{e.employeeNumber} • {toDisplayRole(e.role)}</div>
                                </div>
                                <div style={{ textAlign: 'right' }}>
                                    <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-primary)' }}>
                                        {e.departmentName || 'Unassigned'}
                                    </div>
                                    <div style={{ fontSize: 10, color: 'var(--text-secondary)' }}>{e.jobPositionName || '—'}</div>
                                </div>
                            </div>
                        ))}
                    </div>
                </div>

                <div className="transfer-divider" />

                {/* Panel 2: Department Transfer Form (Fields 1-5 + User Flow) */}
                <div className="transfer-panel">
                    <h4 className="transfer-panel-title" style={{ margin: 0, fontSize: 13.5 }}>
                        <GitBranch size={14} color="var(--primary)" />
                        Department Transfer Form
                    </h4>

                    {selectedEmp ? (
                        <div className="transfer-fields">
                            {/* Employee ID Display Field */}
                            <div className="tf-field">
                                <label className="tf-label">
                                    <span>Employee ID</span>
                                    <span style={{ color: 'var(--status-active)', fontSize: 11 }}>✓ Verified</span>
                                </label>
                                <div className="h-display-box">
                                    <span><strong>#{selectedEmp.employeeNumber}</strong> — {buildName(selectedEmp)}</span>
                                    <StatusBadge status={toDisplayRole(selectedEmp.role)} size="sm" />
                                </div>
                            </div>

                            {/* Current Department/Team (System Display Field, Read-only) */}
                            <div className="tf-field">
                                <label className="tf-label">
                                    <span>Current Department / Team</span>
                                </label>
                                <div className="h-display-box" style={{ background: '#f8fafc' }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                        <Building2 size={15} color="var(--text-secondary)" />
                                        <strong>{currentDeptName}</strong>
                                    </div>
                                    <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{selectedEmp.jobPositionName || 'No position'}</span>
                                </div>
                            </div>

                            {/* New Department/Team (Dropdown Input, Required) */}
                            <div className="tf-field">
                                <label className="tf-label">
                                    <span>New Department / Team <span style={{ color: 'var(--status-failed)' }}>*</span></span>
                                </label>
                                <SearchableSelect
                                    value={targetDeptId}
                                    onChange={val => {
                                        setTargetDeptId(val);
                                        setTargetPosId('');
                                    }}
                                    placeholder="Select destination department/team"
                                    searchPlaceholder="Search departments..."
                                    options={departments
                                        .filter(d => d.isActive && d.id !== selectedEmp?.departmentId)
                                        .map(d => ({ value: d.id, label: d.name }))}
                                    width="100%"
                                />
                            </div>

                            {/* Target Job Position (Optional) */}
                            <div className="tf-field">
                                <label className="tf-label">
                                    <span>Target Job Position (Optional)</span>
                                </label>
                                <SearchableSelect
                                    value={targetPosId}
                                    onChange={val => setTargetPosId(val)}
                                    disabled={!targetDeptId}
                                    placeholder={targetDeptId ? 'Select job position' : 'Select department first'}
                                    searchPlaceholder="Search positions..."
                                    options={targetPositions.map(p => ({ value: p.id, label: p.name }))}
                                    width="100%"
                                />
                            </div>

                            {/* Effective Date of Transfer (Date Input, Required) */}
                            <div className="tf-field">
                                <label className="tf-label">
                                    <span>Effective Date of Transfer <span style={{ color: 'var(--status-failed)' }}>*</span></span>
                                </label>
                                <input
                                    type="date"
                                    className="fm-input"
                                    value={effectiveDate}
                                    onChange={e => setEffectiveDate(e.target.value)}
                                    required
                                />
                            </div>

                            {/* Transfer Summary / Task Scope Preview */}
                            {targetDept && (
                                <div className="transfer-preview">
                                    <div className="tp-row">
                                        <span className="tp-label">Employee</span>
                                        <span className="tp-value">{buildName(selectedEmp)}</span>
                                    </div>
                                    <div className="tp-row">
                                        <span className="tp-label">From Department</span>
                                        <span className="tp-value">{currentDeptName}</span>
                                    </div>
                                    <div className="tp-row">
                                        <span className="tp-label">To Department</span>
                                        <span className="tp-value tp-highlight">{targetDept.name}</span>
                                    </div>
                                    <div className="tp-row">
                                        <span className="tp-label">Task Visibility Scope</span>
                                        <span className="tp-value" style={{ color: 'var(--status-active)' }}>
                                            Reassigned to {targetDept.name}
                                        </span>
                                    </div>
                                </div>
                            )}

                            {/* Confirmation Checkbox (Checkbox Input, Required) */}
                            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, marginTop: 4, padding: '10px 12px', background: 'var(--bg-input)', borderRadius: 8 }}>
                                <input
                                    type="checkbox"
                                    id="transferConfirmCheckbox"
                                    checked={isConfirmed}
                                    onChange={e => setIsConfirmed(e.target.checked)}
                                    style={{ marginTop: 2, cursor: 'pointer' }}
                                />
                                <label htmlFor="transferConfirmCheckbox" style={{ fontSize: 12, color: 'var(--text-primary)', cursor: 'pointer', lineHeight: 1.4 }}>
                                    <strong>Confirmation:</strong> I confirm that I want to transfer this employee to <strong>{targetDept?.name || 'the selected department'}</strong>, effective <strong>{effectiveDate}</strong>, and update their task visibility and assignment scope.
                                </label>
                            </div>

                            {apiErr && (
                                <div className="transfer-error">
                                    <AlertCircle size={14} /> {apiErr}
                                </div>
                            )}

                            <button
                                type="button"
                                className="org-action-btn org-action-btn--primary"
                                style={{ marginTop: 6, height: 38, width: '100%', display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 8, fontSize: 13 }}
                                disabled={!targetDeptId || !isConfirmed || submitting}
                                onClick={handleTransfer}
                            >
                                {submitting ? <Loader2 size={15} className="fm-spin" /> : <ArrowRight size={15} />}
                                {submitting ? 'Transferring...' : 'Transfer Employee'}
                            </button>
                        </div>
                    ) : (
                        <div style={{ padding: 48, textAlign: 'center', color: 'var(--text-secondary)', background: 'var(--bg-input)', borderRadius: 8 }}>
                            <UserCircle2 size={36} style={{ opacity: 0.3, marginBottom: 10 }} />
                            <div style={{ fontWeight: 600, fontSize: 14 }}>No Employee Selected</div>
                            <div style={{ fontSize: 12, marginTop: 4 }}>Search and select an active employee from the left panel to begin transfer.</div>
                        </div>
                    )}
                </div>
            </div>

            {/* Confirmation Dialog (Step 6 & 7) */}
            <ConfirmationModal
                isOpen={confirmTransfer}
                variant="warning"
                title="Confirm Employee Transfer"
                description={
                    selectedEmp && targetDept ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                            <div>Are you sure you want to finalize the transfer for <strong>{buildName(selectedEmp)}</strong> (#{selectedEmp.employeeNumber})?</div>
                            <div style={{ background: '#fffbeb', border: '1px solid #fde68a', padding: '10px 14px', borderRadius: 8, fontSize: 13, color: '#92400e' }}>
                                <div><strong>From:</strong> {currentDeptName}</div>
                                <div><strong>To:</strong> {targetDept.name} {targetPos ? `(${targetPos.name})` : ''}</div>
                                <div><strong>Effective Date:</strong> {effectiveDate}</div>
                            </div>
                            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                                Employee task visibility and department scope will update immediately. This action will be logged in the Audit Log.
                            </div>
                            <PasswordGateField
                                password={transferGatePw}
                                setPassword={v => { setTransferGatePw(v); if (transferGateErr) setTransferGateErr(''); }}
                                showPassword={showTransferGatePw}
                                setShowPassword={setShowTransferGatePw}
                                errorMsg={transferGateErr}
                            />
                        </div>
                    ) : ''
                }
                confirmLabel="Confirm & Finalize Transfer"
                isLoading={submitting}
                onConfirm={doTransfer}
                onCancel={() => { setConfirmTransfer(false); setTransferGatePw(''); setTransferGateErr(''); }}
            />

            {/* Confirmation Message Modal (Step 11) */}
            {showSuccess && (
                <FormModal
                    isOpen={true}
                    onClose={() => setShowSuccess(false)}
                    size="sm"
                    title="Transfer Complete"
                    subtitle="Employee department and task visibility updated"
                >
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, background: 'var(--status-active-bg)', border: '1px solid rgba(5,150,105,0.25)', borderRadius: 10, padding: '12px 14px', marginBottom: 20, fontSize: 13 }}>
                        <CheckCircle2 size={18} style={{ flexShrink: 0, marginTop: 2 }} color="var(--status-active)" />
                        <span>{successMsg}</span>
                    </div>
                    <button className="btn btn-primary" style={{ width: '100%' }} onClick={() => setShowSuccess(false)}>
                        Done
                    </button>
                </FormModal>
            )}
        </div>
    );
}

// ─── Main OrgStructureTab ─────────────────────────────────────────────────────

const isLocalMockOrgEnabled = (): boolean =>
    Boolean(
        import.meta.env.DEV &&
        import.meta.env.MODE !== 'test' &&
        import.meta.env.VITE_LOCAL_MOCK_ORG_STRUCTURE === 'true'
    );

// API list responses arrive as ApiResponse<PagedResult<T>>, ApiResponse<T[]> or a bare array.
const unwrapList = (res: { data: any }) => {
    const d = res.data?.data ?? res.data;
    return d?.items ?? d ?? null;
};

// GET /api/user defaults to 10 rows per page and caps pageSize at 100.
const USER_PAGE_SIZE = 100;
const userPageUrl = (page: number) => `/api/user?pageNumber=${page}&pageSize=${USER_PAGE_SIZE}`;

/**
 * Loads every user: one request when all users fit on page 1, otherwise
 * pages 2..N in parallel. A failed extra page is skipped so the rest still loads.
 */
const fetchAllUsers = async (): Promise<EmployeeDTO[] | null> => {
    const first = await api.get(userPageUrl(1));
    const firstItems = unwrapList(first) as EmployeeDTO[] | null;
    const totalPages = Number((first.data?.data ?? first.data)?.totalPages) || 1;
    if (!Array.isArray(firstItems) || totalPages <= 1) return firstItems;

    const rest = await Promise.all(
        Array.from({ length: totalPages - 1 }, (_, i) =>
            api.get(userPageUrl(i + 2)).then(r => unwrapList(r) as EmployeeDTO[] | null).catch(() => null)
        )
    );
    const byId = new Map<string, EmployeeDTO>();
    [firstItems, ...rest].forEach(page => {
        if (Array.isArray(page)) page.forEach(e => byId.set(e.id, e));
    });
    return Array.from(byId.values());
};

const getLocalMockOrgData = () => {
    if (!isLocalMockOrgEnabled()) return null;
    const mods = (import.meta as any).glob('./orgStructureLocalMockData.ts', { eager: true }) as Record<string, any>;
    return mods['./orgStructureLocalMockData.ts'] ?? null;
};

export interface OrgCoordinatorScope {
    allowedEmployeeIds?: string[];
    allowedEmployeeNumbers?: string[];
    allowedDepartmentIds?: string[];
    coordinatorId?: string;
}

export default function OrgStructureTab({
    initialEmployeeId,
    coordinatorScope,
}: {
    initialEmployeeId?: string | null;
    coordinatorScope?: OrgCoordinatorScope;
} = {}) {
    const [subTab, setSubTab] = useState<SubTab>('org-chart');
    const [selectedEmployeeId, setSelectedEmployeeId] = useState<string | null>(() => {
        if (initialEmployeeId) return initialEmployeeId;
        if (typeof window !== 'undefined' && window.location && window.location.search) {
            try {
                const params = new URLSearchParams(window.location.search);
                return params.get('employeeId') || null;
            } catch {
                return null;
            }
        }
        return null;
    });
    const [departments, setDepartments] = useState<DeptDTO[]>([]);
    const [positions, setPositions] = useState<PosDTO[]>([]);
    const [employees, setEmployees] = useState<EmployeeDTO[]>([]);
    const [teams, setTeams] = useState<TeamDTO[]>([]);
    const [selectedMappingEmp, setSelectedMappingEmp] = useState<EmployeeDTO | null>(null);
    const [isMappingMode, setIsMappingMode] = useState(false);
    const [loading, setLoading] = useState(true);

    const isCoordinatorView = Boolean(coordinatorScope);
    const SUB_TABS: { key: SubTab; label: string }[] = isCoordinatorView
        ? [{ key: 'org-chart', label: 'Org Chart' }]
        : [
            { key: 'org-chart', label: 'Org Chart' },
            { key: 'departments', label: 'Departments' },
            { key: 'positions', label: 'Job Positions' },
            { key: 'transfers', label: 'Transfers' },
        ];

    // Managers see deactivated departments/positions so they can filter and reactivate them;
    // the Coordinator org chart stays active-only. pageSize=100 avoids the API's default page of 10.
    const listQuery = `pageNumber=1&pageSize=100${isCoordinatorView ? '' : '&includeInactive=true'}`;
    const departmentsUrl = `/api/Department?${listQuery}`;
    const positionsUrl = `/api/job-positions?${listQuery}`;

    // Targeted refreshes: a department/position mutation re-fetches only its own list
    // instead of all four org endpoints. On failure the current list is kept.
    const refreshDepartments = async () => {
        try {
            const depts = unwrapList(await api.get<DeptDTO[]>(departmentsUrl)) as DeptDTO[] | null;
            if (Array.isArray(depts)) setDepartments(depts);
        } catch { /* keep current list */ }
    };

    const refreshPositions = async () => {
        try {
            const pos = unwrapList(await api.get<PosDTO[]>(positionsUrl)) as PosDTO[] | null;
            if (Array.isArray(pos)) setPositions(pos);
        } catch { /* keep current list */ }
    };

    const fetchAll = async () => {
        setLoading(true);
        const mock = getLocalMockOrgData();
        try {
            const [deptRes, posRes, emps, teamRes] = await Promise.all([
                api.get<DeptDTO[]>(departmentsUrl),
                api.get<PosDTO[]>(positionsUrl),
                fetchAllUsers(),
                api.get('/api/Team?pageNumber=1&pageSize=200').catch(() => ({ data: null })),
            ]);
            const fromResponse = unwrapList;
            const depts = fromResponse(deptRes) as DeptDTO[] | null;
            const pos = fromResponse(posRes) as PosDTO[] | null;
            const tms = fromResponse(teamRes) as TeamDTO[] | null;
            let nextDepts = Array.isArray(depts) && depts.length > 0 ? depts : (mock?.MOCK_ORG_DEPARTMENTS ?? depts ?? []);
            let nextPos = Array.isArray(pos) ? pos : (mock?.MOCK_ORG_POSITIONS ?? []);
            let nextEmps = Array.isArray(emps) && emps.length > 0 ? emps : (mock?.MOCK_ORG_EMPLOYEES ?? emps ?? []);
            let nextTeams = Array.isArray(tms) && tms.length > 0 ? tms : (mock?.MOCK_ORG_TEAMS ?? tms ?? []);

            if (coordinatorScope) {
                const allowedEmpIds = new Set((coordinatorScope.allowedEmployeeIds ?? []).map(id => id.toLowerCase()));
                const allowedEmpNums = new Set((coordinatorScope.allowedEmployeeNumbers ?? []).map(n => n.toLowerCase()));
                const allowedDeptIds = new Set((coordinatorScope.allowedDepartmentIds ?? []).map(d => d.toLowerCase()));

                nextTeams = nextTeams.filter(t => {
                    const deptMatch = t.departmentId && allowedDeptIds.has(t.departmentId.toLowerCase());
                    const leadMatch = t.teamLeadId && allowedEmpIds.has(t.teamLeadId.toLowerCase());
                    const memberMatch = Array.isArray(t.members) && t.members.some(m => m.userId && allowedEmpIds.has(m.userId.toLowerCase()));
                    return Boolean(deptMatch || leadMatch || memberMatch);
                });

                const teamMemberIds = new Set<string>();
                nextTeams.forEach(t => {
                    if (t.teamLeadId) teamMemberIds.add(t.teamLeadId.toLowerCase());
                    t.members?.forEach(m => { if (m.userId) teamMemberIds.add(m.userId.toLowerCase()); });
                });

                const getAuthUserId = () => {
                    if (coordinatorScope.coordinatorId) return coordinatorScope.coordinatorId.toLowerCase();
                    try {
                        const token = getTabAuthItem('authToken');
                        if (token && token.includes('.')) {
                            const b64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
                            const padded = b64.padEnd(b64.length + (4 - (b64.length % 4)) % 4, '=');
                            const payload = JSON.parse(atob(padded));
                            const id = payload['http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier'] || payload.sub || payload.nameid;
                            if (id) return String(id).toLowerCase();
                        }
                    } catch { /* ignore */ }
                    return (getTabAuthItem('userId') || '').toLowerCase();
                };
                const currentCoordId = getAuthUserId();
                const currentCoordEmpNum = (getTabAuthItem('employeeId') || '').toLowerCase();

                nextEmps = nextEmps.filter(e => {
                    const isManager = toDisplayRole(e.role) === 'Manager' && e.isActive && !e.isDeactivated;
                    const isSelf = Boolean(
                        (currentCoordId && e.id && e.id.toLowerCase() === currentCoordId) ||
                        (currentCoordEmpNum && e.employeeNumber && e.employeeNumber.toLowerCase() === currentCoordEmpNum)
                    );
                    const idMatch = e.id && (allowedEmpIds.has(e.id.toLowerCase()) || teamMemberIds.has(e.id.toLowerCase()));
                    const numMatch = e.employeeNumber && allowedEmpNums.has(e.employeeNumber.toLowerCase());
                    const deptMatch = e.departmentId && allowedDeptIds.has(e.departmentId.toLowerCase());
                    return Boolean(isManager || isSelf || idMatch || numMatch || deptMatch);
                });

                const scopedDeptIds = new Set<string>(allowedDeptIds);
                nextEmps.forEach(e => { if (e.departmentId) scopedDeptIds.add(e.departmentId.toLowerCase()); });
                nextTeams.forEach(t => { if (t.departmentId) scopedDeptIds.add(t.departmentId.toLowerCase()); });

                if (scopedDeptIds.size > 0) {
                    nextDepts = nextDepts.filter(d => Boolean(d.id) && scopedDeptIds.has(d.id.toLowerCase()));
                    const scopedPosIds = new Set(nextEmps.map(e => e.jobPositionId?.toLowerCase()).filter(Boolean) as string[]);
                    nextPos = nextPos.filter(p =>
                        (p.departmentId && scopedDeptIds.has(p.departmentId.toLowerCase())) ||
                        (Boolean(p.id) && scopedPosIds.has(p.id.toLowerCase()))
                    );
                }
            }

            setDepartments(nextDepts);
            setPositions(nextPos);
            setEmployees(nextEmps);
            setTeams(nextTeams);
        } catch {
            if (mock) {
                setDepartments(mock.MOCK_ORG_DEPARTMENTS ?? []);
                setPositions(mock.MOCK_ORG_POSITIONS ?? []);
                setEmployees(mock.MOCK_ORG_EMPLOYEES ?? []);
                setTeams(mock.MOCK_ORG_TEAMS ?? []);
            }
        }
        setLoading(false);
    };

    useEffect(() => { fetchAll(); }, []);

    // Synchronize selectedEmployeeId with browser popstate (back/forward)
    useEffect(() => {
        const handlePopState = () => {
            if (typeof window !== 'undefined' && window.location) {
                try {
                    const params = new URLSearchParams(window.location.search);
                    setSelectedEmployeeId(params.get('employeeId') || null);
                } catch {
                    // Ignore
                }
            }
        };
        window.addEventListener('popstate', handlePopState);
        return () => window.removeEventListener('popstate', handlePopState);
    }, []);

    const handleNavigateToEmployeeDashboard = (empId: string) => {
        setSelectedEmployeeId(empId);
        if (typeof window !== 'undefined' && window.history) {
            try {
                const url = new URL(window.location.href);
                url.searchParams.set('tab', 'org-structure');
                url.searchParams.set('employeeId', empId);
                window.history.pushState({}, '', url.toString());
            } catch {
                // Ignore
            }
        }
    };

    const handleBackToOrgChart = () => {
        setSelectedEmployeeId(null);
        if (typeof window !== 'undefined' && window.history) {
            try {
                const url = new URL(window.location.href);
                url.searchParams.delete('employeeId');
                window.history.pushState({}, '', url.toString());
            } catch {
                // Ignore
            }
        }
    };

    const handleSubTabChange = (t: SubTab) => {
        setSubTab(t);
        setIsMappingMode(false);
        if (selectedEmployeeId) {
            handleBackToOrgChart();
        }
    };

    const handleOpenMapping = (emp?: EmployeeDTO) => {
        if (emp) {
            setSelectedMappingEmp(emp);
        }
        if (selectedEmployeeId) {
            handleBackToOrgChart();
        }
        setSubTab('org-chart');
        setIsMappingMode(true);
    };

    if (loading) {
        return (
            <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', padding: 80, flexDirection: 'column', gap: 12 }}>
                <Loader2 size={28} className="fm-spin" style={{ color: 'var(--primary)' }} />
                <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>Loading organizational structure...</span>
            </div>
        );
    }

    return (
        <div className={isCoordinatorView ? 'org-root org-root--coordinator' : 'org-root'}>
            {!isCoordinatorView && (
                <SubTabNav tabs={SUB_TABS} activeTab={subTab} onTabChange={t => handleSubTabChange(t as SubTab)} />
            )}

            {subTab === 'org-chart' && (
                selectedEmployeeId ? (
                    <EmployeeDashboard
                        employeeId={selectedEmployeeId}
                        onBack={handleBackToOrgChart}
                    />
                ) : isMappingMode ? (
                    <div className="org-content">
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                            <button type="button" className="org-action-btn" onClick={() => setIsMappingMode(false)}>
                                ← Back to Org Chart
                            </button>
                        </div>
                        <HierarchyMappingView
                            employees={employees}
                            departments={departments}
                            positions={positions}
                            selectedInitialEmployee={selectedMappingEmp}
                            onComplete={async () => { await fetchAll(); setIsMappingMode(false); }}
                        />
                    </div>
                ) : (
                    <OrgChartView
                        departments={departments}
                        positions={positions}
                        employees={employees}
                        teams={teams}
                        onOpenMap={handleOpenMapping}
                        onSelectEmployee={handleNavigateToEmployeeDashboard}
                    />
                )
            )}
            {!isCoordinatorView && subTab === 'departments' && (
                <DepartmentsView
                    departments={departments}
                    employees={employees}
                    positions={positions}
                    onRefresh={fetchAll}
                    onDepartmentsChanged={refreshDepartments}
                    onPositionsChanged={refreshPositions}
                />
            )}
            {!isCoordinatorView && subTab === 'positions' && <PositionsView positions={positions} departments={departments} employees={employees} onPositionsChanged={refreshPositions} />}
            {!isCoordinatorView && subTab === 'transfers' && <TransfersView employees={employees} departments={departments} positions={positions} onRefresh={fetchAll} />}
        </div>
    );
}
