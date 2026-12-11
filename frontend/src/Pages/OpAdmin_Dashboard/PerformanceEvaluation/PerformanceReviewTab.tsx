import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { filterHierarchyDepartments } from '../../../components/SystemAccessConfigCard/SystemAccessConfigCard';
import {
    Plus,
    Search,
    Calendar,
    Filter,
    Shield,
    Layers,
    User,
    Building,
    CheckCircle2,
    Clock,
    AlertCircle,
    Loader2,
    RotateCcw,
    Eye,
    X,
    FolderKanban,
    Sliders,
    Users,
    ArrowRight,
    Sparkles,
    ArrowUpDown,
    ClipboardCheck,
    Hourglass
} from 'lucide-react';
import api from '../../../api';
import { useToast } from '../../../components/Toast/Toast';
import SubTabNav from '../../../components/ui/SubTabNav';
import Pagination from '../../../components/ui/Pagination';
import {
    PerformanceReviewSummaryDTO,
    EvaluationTemplate,
    DepartmentOption,
    TeamOption,
    EmployeeOption,
    ReviewScope,
    ReviewWorkflowStatus,
    CreatePerformanceReviewDTO
} from './types';
import {
    fetchReviews,
    fetchTemplates,
    createReview
} from '../../../services/performanceEvaluationService';
import { ReviewDetailView } from './ReviewDetailView';
import { PerformanceErrorBoundary } from './PerformanceErrorBoundary';
import './PerformanceEvaluation.css';

interface PerformanceReviewTabProps {
    departments?: DepartmentOption[];
    teams?: TeamOption[];
    employees?: EmployeeOption[];
    onNavigateToTab?: (tab: string) => void;
}

const EMPTY_DEPARTMENTS: DepartmentOption[] = [];
const EMPTY_TEAMS: TeamOption[] = [];
const EMPTY_EMPLOYEES: EmployeeOption[] = [];

const REVIEW_WORKFLOW_STEPS: Array<{ status: ReviewWorkflowStatus; shortLabel: string; label: string }> = [
    { status: 'Draft', shortLabel: 'Draft', label: 'Draft' },
    { status: 'SelfAssessment', shortLabel: 'Self', label: 'Self-Assessment' },
    { status: 'ManagerReview', shortLabel: 'Manager', label: 'Manager Review' },
    { status: 'HrReview', shortLabel: 'HR', label: 'HR Review' },
    { status: 'Acknowledgment', shortLabel: 'Ack', label: 'Acknowledgment' },
    { status: 'Finalized', shortLabel: 'Final', label: 'Finalized' },
];

const getStatusLabel = (status: ReviewWorkflowStatus): string =>
    REVIEW_WORKFLOW_STEPS.find(s => s.status === status)?.label || status;

export const PerformanceReviewTab: React.FC<PerformanceReviewTabProps> = ({
    departments = EMPTY_DEPARTMENTS,
    teams: initialTeams = EMPTY_TEAMS,
    employees: initialEmployees = EMPTY_EMPLOYEES,
    onNavigateToTab
}) => {
    let toastMethods = { success: (_m: string) => {}, error: (_m: string) => {}, info: (_m: string) => {} };
    try {
        const t = useToast();
        if (t) {
            toastMethods = { success: t.success, error: t.error, info: t.info };
        }
    } catch {
        // Fallback outside ToastProvider
    }
    const { success, error } = toastMethods;

    // Review list state
    const [reviews, setReviews] = useState<PerformanceReviewSummaryDTO[]>([]);
    const [templates, setTemplates] = useState<EvaluationTemplate[]>([]);
    const [teamsList, setTeamsList] = useState<TeamOption[]>(initialTeams);
    const [employeesList, setEmployeesList] = useState<EmployeeOption[]>(initialEmployees);
    const [loading, setLoading] = useState<boolean>(true);
    const [apiError, setApiError] = useState<string>('');
    const [isUsingLocalMock, setIsUsingLocalMock] = useState<boolean>(false);

    // Detail view mode
    const [selectedReviewId, setSelectedReviewId] = useState<string | null>(null);

    // Filters
    const [searchQuery, setSearchQuery] = useState<string>('');
    const [filterStatus, setFilterStatus] = useState<ReviewWorkflowStatus | 'ALL'>('ALL');
    const [filterScope, setFilterScope] = useState<ReviewScope | 'ALL'>('ALL');
    const [filterTemplateId, setFilterTemplateId] = useState<string>('ALL');
    const [startDate, setStartDate] = useState<string>('');
    const [endDate, setEndDate] = useState<string>('');
    const [quickBucket, setQuickBucket] = useState<'ALL' | 'PENDING' | 'IN_PROGRESS' | 'FINALIZED'>('ALL');
    const [sortBy, setSortBy] = useState<'newest' | 'oldest' | 'title' | 'stage'>('newest');

    // Pagination (Speedex OneUI table pattern)
    const [currentPage, setCurrentPage] = useState<number>(1);
    const pageSize = 6;

    // Create Modal state
    const [isCreateModalOpen, setIsCreateModalOpen] = useState<boolean>(false);
    const [isCreating, setIsCreating] = useState<boolean>(false);
    const [formErrors, setFormErrors] = useState<Record<string, string>>({});
    const [createForm, setCreateForm] = useState<CreatePerformanceReviewDTO>({
        templateId: '',
        title: '',
        description: '',
        scope: 'Department',
        periodStart: '',
        periodEnd: '',
        departmentId: '',
        teamId: '',
        employeeId: undefined
    });

    // Synchronize teams prop or fetch teams if empty
    useEffect(() => {
        if (initialTeams && initialTeams.length > 0) {
            setTeamsList(initialTeams);
            return;
        }

        let isMounted = true;
        api.get('/api/Team?pageNumber=1&pageSize=100')
            .then(res => {
                if (!isMounted) return;
                const items = res.data?.data?.items ?? (Array.isArray(res.data?.data) ? res.data.data : (Array.isArray(res.data) ? res.data : []));
                if (Array.isArray(items)) {
                    const mapped: TeamOption[] = items.map((t: any) => ({
                        id: t.id ?? t.teamId,
                        name: t.name ?? t.teamName,
                        departmentId: t.departmentId ?? t.department?.id,
                        departmentName: t.departmentName ?? t.department?.name,
                        memberCount: t.memberCount ?? t.members?.length ?? 0,
                        members: t.members ?? [],
                        isActive: t.isActive ?? true
                    }));
                    setTeamsList(mapped);
                }
            })
            .catch(() => {
                // Silently ignore if endpoint is not accessible in this context
            });

        return () => {
            isMounted = false;
        };
    }, [initialTeams]);

    const teamsListRef = useRef<TeamOption[]>(teamsList);
    teamsListRef.current = teamsList;

    // Synchronize employees prop or fetch users if empty
    useEffect(() => {
        if (initialEmployees && initialEmployees.length > 0) {
            setEmployeesList(initialEmployees);
            return;
        }

        const extractFromTeams = (teams: TeamOption[]): EmployeeOption[] => {
            const extracted: EmployeeOption[] = [];
            const seen = new Set<string>();
            for (const tm of teams) {
                for (const mem of tm.members || []) {
                    const uid = mem.userId || mem.id;
                    if (uid && !seen.has(uid)) {
                        seen.add(uid);
                        extracted.push({
                            id: uid,
                            fullName: mem.fullName || mem.employeeName || 'Staff Member',
                            role: (mem as any).role || 'Team Member',
                            departmentId: tm.departmentId || null,
                            departmentName: tm.departmentName || null,
                            teamId: tm.id,
                            isActive: true
                        });
                    }
                }
            }
            return extracted;
        };

        let isMounted = true;
        api.get('/api/User?pageNumber=1&pageSize=200')
            .then(res => {
                if (!isMounted) return;
                const items = res.data?.data?.items ?? (Array.isArray(res.data?.data) ? res.data.data : (Array.isArray(res.data) ? res.data : []));
                if (Array.isArray(items) && items.length > 0) {
                    const mapped: EmployeeOption[] = items
                        .filter((u: any) => u.isActive !== false && !u.isDeactivated)
                        .map((u: any) => {
                            const name = (u.fullName ?? (u.firstName ? `${u.firstName} ${u.lastName}`.trim() : u.employeeName) ?? u.username ?? 'Staff').trim();
                            const role = u.role ?? u.roleName ?? u.jobPositionName ?? 'Staff';
                            return {
                                id: u.id ?? u.userId,
                                fullName: name,
                                role: typeof role === 'number' ? (role === 1 ? 'Admin' : role === 2 ? 'Manager' : 'Staff') : String(role),
                                departmentId: u.departmentId ?? u.department?.id ?? null,
                                departmentName: u.departmentName ?? u.department?.name ?? null,
                                teamId: u.teamId ?? null,
                                isActive: u.isActive ?? true
                            };
                        });
                    setEmployeesList(mapped);
                } else if (teamsListRef.current.length > 0) {
                    const extracted = extractFromTeams(teamsListRef.current);
                    if (extracted.length > 0) {
                        setEmployeesList(extracted);
                    }
                }
            })
            .catch(() => {
                if (!isMounted) return;
                if (teamsListRef.current.length > 0) {
                    const extracted = extractFromTeams(teamsListRef.current);
                    if (extracted.length > 0) {
                        setEmployeesList(extracted);
                    }
                }
            });

        return () => {
            isMounted = false;
        };
    }, [initialEmployees]);

    // Load active templates (once on mount and on manual refresh)
    const loadTemplates = useCallback(async () => {
        const isLocalMockEnabled =
            import.meta.env.DEV &&
            import.meta.env.VITE_LOCAL_MOCK_PERFORMANCE_REVIEWS === 'true';

        try {
            const loadedTemplates = await fetchTemplates({ activeOnly: true });
            if (isLocalMockEnabled && loadedTemplates.length === 0) {
                try {
                    const mockModulePath = './performanceReviewLocalMockData.ts';
                    const mod = await import(/* @vite-ignore */ mockModulePath);
                    setTemplates(mod.MOCK_EVALUATION_TEMPLATES || []);
                    return;
                } catch {
                    // Fall through to set empty templates
                }
            }
            setTemplates(loadedTemplates);
        } catch (err: any) {
            if (isLocalMockEnabled) {
                try {
                    const mockModulePath = './performanceReviewLocalMockData.ts';
                    const mod = await import(/* @vite-ignore */ mockModulePath);
                    setTemplates(mod.MOCK_EVALUATION_TEMPLATES || []);
                    return;
                } catch {
                    // Fall through to standard error handling
                }
            }
            const msg = err?.response?.data?.message || err?.message || 'Failed to load evaluation templates.';
            error(msg);
        }
    }, [error]);

    // Load reviews (on mount, filter changes, and manual refresh)
    const loadReviews = useCallback(async () => {
        setLoading(true);
        setApiError('');
        const isLocalMockEnabled =
            import.meta.env.DEV &&
            import.meta.env.VITE_LOCAL_MOCK_PERFORMANCE_REVIEWS === 'true';

        try {
            const loadedReviews = await fetchReviews({
                status: filterStatus !== 'ALL' ? filterStatus : undefined,
                scope: filterScope !== 'ALL' ? filterScope : undefined,
                startDate: startDate || undefined,
                endDate: endDate || undefined
            });

            if (isLocalMockEnabled && loadedReviews.length === 0) {
                try {
                    const mockModulePath = './performanceReviewLocalMockData.ts';
                    const mod = await import(/* @vite-ignore */ mockModulePath);
                    const allMockReviews: PerformanceReviewSummaryDTO[] = mod.MOCK_PERFORMANCE_REVIEWS || [];
                    const filteredMock = allMockReviews.filter(r => {
                        if (filterStatus !== 'ALL' && r.status !== filterStatus) return false;
                        if (filterScope !== 'ALL' && r.scope !== filterScope) return false;
                        if (startDate && r.periodEnd < startDate) return false;
                        if (endDate && r.periodStart > endDate) return false;
                        return true;
                    });
                    setReviews(filteredMock);
                    setIsUsingLocalMock(true);
                    return;
                } catch {
                    // Fall through to standard handling
                }
            }

            setIsUsingLocalMock(false);
            setReviews(loadedReviews);
        } catch (err: any) {
            if (isLocalMockEnabled) {
                try {
                    const mockModulePath = './performanceReviewLocalMockData.ts';
                    const mod = await import(/* @vite-ignore */ mockModulePath);
                    const allMockReviews: PerformanceReviewSummaryDTO[] = mod.MOCK_PERFORMANCE_REVIEWS || [];
                    const filteredMock = allMockReviews.filter(r => {
                        if (filterStatus !== 'ALL' && r.status !== filterStatus) return false;
                        if (filterScope !== 'ALL' && r.scope !== filterScope) return false;
                        if (startDate && r.periodEnd < startDate) return false;
                        if (endDate && r.periodStart > endDate) return false;
                        return true;
                    });
                    setReviews(filteredMock);
                    setIsUsingLocalMock(true);
                    return;
                } catch {
                    // Fall through to standard error handling
                }
            }
            setIsUsingLocalMock(false);
            const msg = err?.response?.data?.message || err?.message || 'Failed to load performance reviews.';
            setApiError(msg);
            error(msg);
        } finally {
            setLoading(false);
        }
    }, [filterStatus, filterScope, startDate, endDate, error]);

    const loadData = useCallback(async () => {
        await Promise.all([loadReviews(), loadTemplates()]);
    }, [loadReviews, loadTemplates]);

    useEffect(() => {
        loadTemplates();
    }, [loadTemplates]);

    useEffect(() => {
        loadReviews();
    }, [loadReviews]);

    // Summary counts for global status cards & quick-filter pills
    const summaryStats = useMemo(() => {
        const total = reviews.length;
        const managerAction = reviews.filter(r => r.status === 'ManagerReview').length;
        const pendingBucket = reviews.filter(
            r => r.status === 'Draft' || r.status === 'SelfAssessment'
        ).length;
        const inProgressBucket = reviews.filter(
            r => r.status === 'ManagerReview' || r.status === 'HrReview' || r.status === 'Acknowledgment'
        ).length;
        const awaitingSignOff = reviews.filter(r => r.status === 'Acknowledgment').length;
        const finalized = reviews.filter(r => r.isFinalized || r.status === 'Finalized').length;
        return { total, managerAction, pendingBucket, inProgressBucket, awaitingSignOff, finalized };
    }, [reviews]);

    // Client-side filtering for template, quick bucket, search query, and sorting
    const filteredReviews = useMemo(() => {
        const filtered = reviews.filter(rev => {
            if (quickBucket === 'PENDING' && rev.status !== 'Draft' && rev.status !== 'SelfAssessment') {
                return false;
            }
            if (
                quickBucket === 'IN_PROGRESS' &&
                rev.status !== 'ManagerReview' &&
                rev.status !== 'HrReview' &&
                rev.status !== 'Acknowledgment'
            ) {
                return false;
            }
            if (quickBucket === 'FINALIZED' && !rev.isFinalized && rev.status !== 'Finalized') {
                return false;
            }
            if (filterTemplateId !== 'ALL' && rev.templateId !== filterTemplateId) {
                return false;
            }
            if (searchQuery.trim()) {
                const q = searchQuery.toLowerCase();
                const matchTitle = rev.title?.toLowerCase().includes(q);
                const matchTemplate = rev.templateTitle?.toLowerCase().includes(q);
                const matchDept = rev.departmentName?.toLowerCase().includes(q);
                const matchEmp = rev.employeeName?.toLowerCase().includes(q);
                const matchTeam = rev.teamName?.toLowerCase().includes(q);
                if (!matchTitle && !matchTemplate && !matchDept && !matchEmp && !matchTeam) {
                    return false;
                }
            }
            return true;
        });

        const sorted = [...filtered];
        sorted.sort((a, b) => {
            if (sortBy === 'title') {
                return (a.title || '').localeCompare(b.title || '');
            }
            if (sortBy === 'stage') {
                const idxA = REVIEW_WORKFLOW_STEPS.findIndex(s => s.status === a.status);
                const idxB = REVIEW_WORKFLOW_STEPS.findIndex(s => s.status === b.status);
                return idxB - idxA;
            }
            const dateA = new Date(a.createdAt || a.periodStart || 0).getTime();
            const dateB = new Date(b.createdAt || b.periodStart || 0).getTime();
            return sortBy === 'oldest' ? dateA - dateB : dateB - dateA;
        });
        return sorted;
    }, [reviews, quickBucket, filterTemplateId, searchQuery, sortBy]);

    // Pagination calculations
    const totalRecords = filteredReviews.length;
    const totalPages = Math.max(1, Math.ceil(totalRecords / pageSize));
    const paginatedReviews = useMemo(() => {
        const start = (currentPage - 1) * pageSize;
        return filteredReviews.slice(start, start + pageSize);
    }, [filteredReviews, currentPage, pageSize]);

    // Reset pagination on filter change
    useEffect(() => {
        setCurrentPage(1);
    }, [searchQuery, filterStatus, filterScope, filterTemplateId, startDate, endDate, pageSize]);

    const handleClearFilters = () => {
        setSearchQuery('');
        setFilterStatus('ALL');
        setFilterScope('ALL');
        setFilterTemplateId('ALL');
        setStartDate('');
        setEndDate('');
        setQuickBucket('ALL');
    };

    // Create Modal handlers
    const openCreateModal = () => {
        const now = new Date();
        const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().slice(0, 10);
        const endOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString().slice(0, 10);

        setCreateForm({
            templateId: templates.length > 0 ? templates[0].id || '' : '',
            title: '',
            description: '',
            scope: 'Department',
            periodStart: startOfMonth,
            periodEnd: endOfMonth,
            departmentId: departments.length > 0 ? departments[0].id : '',
            teamId: '',
            employeeId: undefined
        });
        setFormErrors({});
        setIsCreateModalOpen(true);
    };

    // Filtered accessible employees for Individual scope review creation
    const filteredEmployees = useMemo(() => {
        return employeesList.filter(emp => {
            if (createForm.departmentId) {
                const empTeam = teamsList.find(t => t.id === emp.teamId || t.members?.some(m => (m.userId || m.id) === emp.id));
                const empDeptId = emp.departmentId || empTeam?.departmentId;
                if (empDeptId && empDeptId !== createForm.departmentId) {
                    return false;
                }
            }

            if (createForm.teamId) {
                const team = teamsList.find(t => t.id === createForm.teamId);
                const isMember = team?.members?.some(m => (m.userId || m.id) === emp.id) || emp.teamId === createForm.teamId;
                if (!isMember) {
                    return false;
                }
            }
            return true;
        });
    }, [employeesList, createForm.departmentId, createForm.teamId, teamsList]);

    const validateCreateForm = (): boolean => {
        const errors: Record<string, string> = {};
        if (!createForm.title.trim()) {
            errors.title = 'Review title is required.';
        }
        if (!createForm.templateId) {
            errors.templateId = 'Please select an evaluation template.';
        }
        if (!createForm.periodStart) {
            errors.periodStart = 'Period start date is required.';
        }
        if (!createForm.periodEnd) {
            errors.periodEnd = 'Period end date is required.';
        } else if (createForm.periodStart && createForm.periodEnd < createForm.periodStart) {
            errors.periodEnd = 'Period end date cannot be earlier than start date.';
        }
        if (createForm.scope === 'Department' && !createForm.departmentId) {
            errors.departmentId = 'Department selection is required for department scope.';
        }
        if (createForm.scope === 'Team') {
            if (!createForm.teamId) {
                errors.teamId = 'Team selection is required for team scope.';
            } else {
                const selectedTeam = teamsList.find(t => t.id === createForm.teamId);
                const memberCount = selectedTeam ? (selectedTeam.memberCount ?? selectedTeam.members?.length ?? 0) : 0;
                if (selectedTeam && memberCount === 0) {
                    errors.teamId = 'Selected team has 0 members. Team reviews require at least 1 member.';
                }
            }
        }
        if (createForm.scope === 'Individual' && !createForm.employeeId) {
            errors.employeeId = 'Employee selection is required for individual scope reviews.';
        }

        setFormErrors(errors);
        return Object.keys(errors).length === 0;
    };

    const handleCreateSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!validateCreateForm()) return;

        setIsCreating(true);
        try {
            const selectedTeam = teamsList.find(t => t.id === createForm.teamId);
            const created = await createReview({
                ...createForm,
                departmentId: createForm.scope === 'Department'
                    ? createForm.departmentId
                    : (createForm.scope === 'Team' ? (selectedTeam?.departmentId || undefined) : (createForm.departmentId || undefined)),
                teamId: createForm.scope === 'Team' ? createForm.teamId : (createForm.scope === 'Individual' ? (createForm.teamId || undefined) : undefined),
                employeeId: createForm.scope === 'Individual' ? createForm.employeeId : undefined
            });
            const createdTitle = created?.title || createForm.title || 'Review';
            success(`Performance review '${createdTitle}' created successfully.`);
            setIsCreateModalOpen(false);
            await loadData();
            // Automatically open detail view of newly created review
            const newId = created?.id || (created as any)?.reviewId || (created as any)?.data?.id;
            if (newId) {
                setSelectedReviewId(newId);
            }
        } catch (err: any) {
            const msg = err.response?.data?.message || err.message || 'Failed to create performance review.';
            error(msg);
        } finally {
            setIsCreating(false);
        }
    };

    // If detail view is open
    if (selectedReviewId) {
        return (
            <PerformanceErrorBoundary onReset={() => {
                setSelectedReviewId(null);
                loadData();
            }}>
                <ReviewDetailView
                    reviewId={selectedReviewId}
                    onBack={() => {
                        setSelectedReviewId(null);
                        loadData();
                    }}
                />
            </PerformanceErrorBoundary>
        );
    }

    const hasActiveFilters = Boolean(
        searchQuery ||
        filterStatus !== 'ALL' ||
        filterScope !== 'ALL' ||
        filterTemplateId !== 'ALL' ||
        startDate ||
        endDate ||
        quickBucket !== 'ALL'
    );

    return (
        <div className="pe-reviews-tab-container pe-compact-view">
            {/* Compact Hero Card: Title + Actions on left, Filters on right */}
            <div className="pe-hero-overview-card">
                <div className="pe-hero-left">
                    <div className="pe-header-title">
                        <div className="pe-header-title-row">
                            <h2>
                                <FolderKanban size={18} color="var(--teal, #00A99D)" />
                                Performance Reviews & Evaluations
                            </h2>
                            {isUsingLocalMock && (
                                <span className="pe-local-mock-pill" title="Using local-device-only preview data">
                                    <Sparkles size={11} /> Local Preview Data
                                </span>
                            )}
                        </div>
                        <p>
                            Track, rate, and advance employee evaluation cycles through structured workflow stages.
                        </p>
                    </div>

                    <div className="pe-header-actions">
                        <button
                            type="button"
                            className="pe-btn pe-btn-secondary pe-btn-sm"
                            onClick={loadData}
                            disabled={loading}
                            title="Refresh Reviews"
                        >
                            <RotateCcw size={13} />
                            Refresh
                        </button>
                        <button
                            type="button"
                            className="pe-btn pe-btn-secondary pe-btn-sm"
                            onClick={() => onNavigateToTab?.('evaluation_templates')}
                            title="Manage Evaluation Templates"
                            data-testid="pe-manage-templates-btn"
                        >
                            <Sliders size={13} />
                            Manage Templates
                        </button>
                        <button
                            type="button"
                            className="pe-btn pe-btn-primary pe-btn-sm"
                            onClick={openCreateModal}
                        >
                            <Plus size={14} />
                            New Review Cycle
                        </button>
                    </div>
                </div>

                {/* Filters Panel (in place of status cards) */}
                <div className="pe-hero-filters-panel" aria-label="Review Filters">
                    <div className="pe-hero-filters-header">
                        <span className="pe-hero-filters-title">
                            <Filter size={13} /> Filters
                        </span>
                        {hasActiveFilters && (
                            <button
                                type="button"
                                className="pe-btn pe-btn-secondary pe-btn-sm pe-hero-reset-btn"
                                onClick={handleClearFilters}
                                title="Reset all filters"
                            >
                                <RotateCcw size={12} /> Reset Filters
                            </button>
                        )}
                    </div>

                    <div className="pe-hero-filters-grid">
                        <div className="pe-sidebar-field pe-filter-span-2">
                            <label htmlFor="pe-filter-search" className="pe-filter-label">Search</label>
                            <div className="pe-search-input">
                                <Search size={14} className="pe-search-icon" />
                                <input
                                    id="pe-filter-search"
                                    type="text"
                                    placeholder="Search review by title, template..."
                                    value={searchQuery}
                                    onChange={e => setSearchQuery(e.target.value)}
                                />
                            </div>
                        </div>

                        <div className="pe-sidebar-field">
                            <label htmlFor="pe-filter-scope" className="pe-filter-label">Scope</label>
                            <select
                                id="pe-filter-scope"
                                className="pe-filter-select"
                                value={filterScope}
                                onChange={e => setFilterScope(e.target.value as any)}
                            >
                                <option value="ALL">All Scopes</option>
                                <option value="Department">Department</option>
                                <option value="Team">Team</option>
                                <option value="Individual">Individual</option>
                            </select>
                        </div>

                        <div className="pe-sidebar-field">
                            <label htmlFor="pe-filter-template" className="pe-filter-label">Template</label>
                            <select
                                id="pe-filter-template"
                                className="pe-filter-select"
                                value={filterTemplateId}
                                onChange={e => setFilterTemplateId(e.target.value)}
                            >
                                <option value="ALL">All Templates</option>
                                {templates.map(tmpl => (
                                    <option key={tmpl.id} value={tmpl.id}>
                                        {tmpl.title}
                                    </option>
                                ))}
                            </select>
                        </div>

                        <div className="pe-sidebar-field">
                            <label htmlFor="pe-filter-start-date" className="pe-filter-label">From</label>
                            <input
                                id="pe-filter-start-date"
                                type="date"
                                className="pe-filter-date-input"
                                value={startDate}
                                onChange={e => setStartDate(e.target.value)}
                                title="Evaluation Start Date"
                            />
                        </div>

                        <div className="pe-sidebar-field">
                            <label htmlFor="pe-filter-end-date" className="pe-filter-label">To</label>
                            <input
                                id="pe-filter-end-date"
                                type="date"
                                className="pe-filter-date-input"
                                value={endDate}
                                onChange={e => setEndDate(e.target.value)}
                                title="Evaluation End Date"
                            />
                        </div>
                    </div>
                </div>
            </div>

            {/* Full-Width Main Column: Quick Pill Tabs + Horizontal Review Rows */}
            <div className="pe-main-column">
                    <div className="pe-list-toolbar">
                        <SubTabNav
                            className="tasks-subtab-nav pe-subtab-nav"
                            tabs={[
                                { key: 'ALL', label: 'All Reviews', icon: <ClipboardCheck size={13} />, badge: summaryStats.total },
                                { key: 'PENDING', label: 'Pending', icon: <Hourglass size={13} />, badge: summaryStats.pendingBucket },
                                { key: 'IN_PROGRESS', label: 'In Progress', icon: <Clock size={13} />, badge: summaryStats.inProgressBucket },
                                { key: 'FINALIZED', label: 'Finalized', icon: <CheckCircle2 size={13} />, badge: summaryStats.finalized },
                            ]}
                            activeTab={quickBucket}
                            onTabChange={key => setQuickBucket(key as 'ALL' | 'PENDING' | 'IN_PROGRESS' | 'FINALIZED')}
                        />

                        <div className="pe-sort-control">
                            <ArrowUpDown size={13} />
                            <label htmlFor="pe-sort-select">Sort by:</label>
                            <select
                                id="pe-sort-select"
                                className="pe-filter-select pe-sort-select"
                                value={sortBy}
                                onChange={e => setSortBy(e.target.value as any)}
                            >
                                <option value="newest">Newest First</option>
                                <option value="oldest">Oldest First</option>
                                <option value="title">Title (A–Z)</option>
                                <option value="stage">Stage Progress</option>
                            </select>
                        </div>
                    </div>

                    {/* Content / List Area */}
                    {loading ? (
                        <div className="pe-loading-state">
                            <Loader2 className="pe-spinner" size={28} />
                            <p>Loading performance reviews...</p>
                        </div>
                    ) : apiError ? (
                        <div className="pe-error-card">
                            <AlertCircle size={24} color="#ee5d50" />
                            <h4>Failed to Retrieve Reviews</h4>
                            <p>{apiError}</p>
                            <button type="button" className="pe-btn pe-btn-secondary pe-btn-sm" onClick={loadData}>
                                Retry
                            </button>
                        </div>
                    ) : paginatedReviews.length === 0 ? (
                        <div className="pe-empty-state">
                            <FolderKanban size={34} color="#94a3b8" />
                            <h4>No Performance Reviews Found</h4>
                            <p>
                                {reviews.length === 0
                                    ? 'No evaluation cycles have been initiated yet. Click "New Review Cycle" to create your first performance review.'
                                    : 'No review cycles match the current filter criteria. Try adjusting or clearing your filters.'}
                            </p>
                            {reviews.length === 0 && (
                                <button type="button" className="pe-btn pe-btn-primary pe-btn-sm" onClick={openCreateModal}>
                                    <Plus size={14} /> Create Review Cycle
                                </button>
                            )}
                        </div>
                    ) : (
                        <div className="pe-reviews-list">
                            {paginatedReviews.map(rev => {
                                const stageIndex = Math.max(0, REVIEW_WORKFLOW_STEPS.findIndex(s => s.status === rev.status));
                                const progressPct = Math.round(((stageIndex + 1) / REVIEW_WORKFLOW_STEPS.length) * 100);
                                return (
                                    <div
                                        key={rev.id}
                                        className={`pe-review-row-card pe-card-stage-${rev.status.toLowerCase()}`}
                                        onClick={() => setSelectedReviewId(rev.id)}
                                        role="button"
                                        tabIndex={0}
                                        onKeyDown={e => {
                                            if (e.key === 'Enter' || e.key === ' ') {
                                                setSelectedReviewId(rev.id);
                                            }
                                        }}
                                        data-testid={`review-card-${rev.id}`}
                                    >
                                        {/* Left Zone: Icon + Title + Template + Description */}
                                        <div className="pe-row-left">
                                            <div className={`pe-row-icon pe-row-icon-${rev.status.toLowerCase()}`}>
                                                <Calendar size={17} />
                                            </div>
                                            <div className="pe-row-title-block">
                                                <h4 className="pe-review-card-title">{rev.title}</h4>
                                                <span className="pe-review-card-template-sub">
                                                    <Layers size={12} /> {rev.templateTitle}
                                                </span>
                                                {rev.description && (
                                                    <p className="pe-review-card-desc">{rev.description}</p>
                                                )}
                                            </div>
                                        </div>

                                        {/* Middle Zone: Stage Progress + Badges + Dates */}
                                        <div className="pe-row-middle">
                                            <div className="pe-card-progress">
                                                <div className="pe-card-progress-header">
                                                    <span className="pe-card-progress-stage">
                                                        Stage {stageIndex + 1} of {REVIEW_WORKFLOW_STEPS.length} — {getStatusLabel(rev.status)}
                                                    </span>
                                                    <span className="pe-card-progress-pct">{progressPct}%</span>
                                                </div>
                                                <div className="pe-card-progress-track" aria-hidden="true">
                                                    {REVIEW_WORKFLOW_STEPS.map((step, idx) => (
                                                        <div
                                                            key={step.status}
                                                            className={`pe-card-progress-segment ${
                                                                idx < stageIndex
                                                                    ? 'is-done'
                                                                    : idx === stageIndex
                                                                        ? 'is-current'
                                                                        : 'is-upcoming'
                                                            }`}
                                                            title={step.label}
                                                        />
                                                    ))}
                                                </div>
                                            </div>

                                            <div className="pe-row-meta-line">
                                                <div className="pe-badges-row">
                                                    <span className="pe-badge pe-badge-role">
                                                        <Shield size={11} /> {rev.scope}
                                                    </span>
                                                    {rev.departmentName && (
                                                        <span className="pe-badge pe-badge-kpi">
                                                            <Building size={11} /> {rev.departmentName}
                                                        </span>
                                                    )}
                                                    {rev.teamName && (
                                                        <span className="pe-badge pe-badge-team">
                                                            <Users size={11} /> {rev.teamName}
                                                        </span>
                                                    )}
                                                    {rev.employeeName && (
                                                        <span className="pe-badge pe-badge-ai">
                                                            <User size={11} /> {rev.employeeName}
                                                        </span>
                                                    )}
                                                    {rev.isFinalized && (
                                                        <span className="pe-badge pe-badge-finalized">
                                                            <CheckCircle2 size={11} /> Finalized
                                                        </span>
                                                    )}
                                                </div>
                                                <div className="pe-period-meta-span">
                                                    <Calendar size={12} />
                                                    <span>{rev.periodStart?.slice(0, 10)} to {rev.periodEnd?.slice(0, 10)}</span>
                                                </div>
                                            </div>
                                        </div>

                                        {/* Right Zone: Status Badge + Action CTA */}
                                        <div className="pe-row-right">
                                            <span className={`pe-workflow-badge pe-stage-${rev.status.toLowerCase()}`}>
                                                {rev.status}
                                            </span>
                                            <button
                                                type="button"
                                                className="pe-btn pe-btn-sm pe-btn-primary"
                                                onClick={e => {
                                                    e.stopPropagation();
                                                    setSelectedReviewId(rev.id);
                                                }}
                                            >
                                                <Eye size={13} />
                                                {rev.isFinalized ? 'View Results' : 'View / Rate'}
                                                <ArrowRight size={13} />
                                            </button>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}

            {/* Pagination Controls (Table Pagination Layout) */}
            {filteredReviews.length > 0 && (
                <div className="table-card-pagination-bar">
                    <span className="table-card-pagination-info">
                        Showing {Math.min((currentPage - 1) * pageSize + 1, filteredReviews.length)}–
                        {Math.min(currentPage * pageSize, filteredReviews.length)} of {filteredReviews.length} reviews
                    </span>
                    <Pagination
                        currentPage={currentPage}
                        totalPages={totalPages}
                        onPageChange={setCurrentPage}
                    />
                </div>
            )}
            </div>

            {/* Create Review Modal */}
            {isCreateModalOpen && (
                <div className="pe-modal-overlay">
                    <div className="pe-modal-card">
                        <div className="pe-modal-header">
                            <h3>
                                <FolderKanban size={18} color="var(--teal, #00A99D)" />
                                Create Performance Review Cycle
                            </h3>
                            <button
                                type="button"
                                className="pe-btn-icon"
                                onClick={() => setIsCreateModalOpen(false)}
                                aria-label="Close modal"
                            >
                                <X size={16} />
                            </button>
                        </div>

                        <form onSubmit={handleCreateSubmit} className="pe-modal-form">
                            {/* Template Selector */}
                            <div className="pe-form-group">
                                <label htmlFor="new-rev-template">
                                    Evaluation Template <span className="pe-req">*</span>
                                </label>
                                <select
                                    id="new-rev-template"
                                    value={createForm.templateId}
                                    onChange={e => setCreateForm(prev => ({ ...prev, templateId: e.target.value }))}
                                >
                                    <option value="">-- Select Template --</option>
                                    {templates.map(tmpl => (
                                        <option key={tmpl.id} value={tmpl.id}>
                                            {tmpl.title} ({tmpl.sections.length} sections, {tmpl.isAiEnabled ? 'AI Enabled' : 'No AI'})
                                        </option>
                                    ))}
                                </select>
                                {formErrors.templateId && <span className="pe-error-text">{formErrors.templateId}</span>}
                            </div>

                            {/* Title */}
                            <div className="pe-form-group">
                                <label htmlFor="new-rev-title">
                                    Review Cycle Title <span className="pe-req">*</span>
                                </label>
                                <input
                                    id="new-rev-title"
                                    type="text"
                                    placeholder="e.g. Q4 2026 Logistics Courier Performance Review"
                                    value={createForm.title}
                                    onChange={e => setCreateForm(prev => ({ ...prev, title: e.target.value }))}
                                />
                                {formErrors.title && <span className="pe-error-text">{formErrors.title}</span>}
                            </div>

                            {/* Description */}
                            <div className="pe-form-group">
                                <label htmlFor="new-rev-desc">Description</label>
                                <textarea
                                    id="new-rev-desc"
                                    rows={2}
                                    placeholder="Optional notes or evaluation cycle context..."
                                    value={createForm.description || ''}
                                    onChange={e => setCreateForm(prev => ({ ...prev, description: e.target.value }))}
                                />
                            </div>

                            {/* Scope Selector */}
                            <div className="pe-form-group">
                                <label htmlFor="new-rev-scope">
                                    Evaluation Scope <span className="pe-req">*</span>
                                </label>
                                <select
                                    id="new-rev-scope"
                                    value={createForm.scope}
                                    onChange={e => {
                                        const nextScope = e.target.value as ReviewScope;
                                        setCreateForm(prev => ({
                                            ...prev,
                                            scope: nextScope,
                                            departmentId: nextScope === 'Individual' ? '' : (prev.departmentId || (departments.length > 0 ? departments[0].id : '')),
                                            teamId: nextScope === 'Team' ? prev.teamId || '' : (nextScope === 'Individual' ? '' : prev.teamId),
                                            employeeId: undefined
                                        }));
                                        setFormErrors(prev => {
                                            const next = { ...prev };
                                            delete next.departmentId;
                                            delete next.teamId;
                                            delete next.employeeId;
                                            return next;
                                        });
                                    }}
                                >
                                    <option value="Department">Department (All employees in department)</option>
                                    <option value="Team">Team (All employees in team)</option>
                                    <option value="Individual">Individual (Single employee)</option>
                                </select>
                            </div>

                            {/* Department (if Department scope) */}
                            {createForm.scope === 'Department' && (
                                <div className="pe-form-group">
                                    <label htmlFor="new-rev-dept">
                                        Target Department <span className="pe-req">*</span>
                                    </label>
                                    <select
                                        id="new-rev-dept"
                                        value={createForm.departmentId || ''}
                                        onChange={e => {
                                            setCreateForm(prev => ({ ...prev, departmentId: e.target.value }));
                                            setFormErrors(prev => {
                                                const next = { ...prev };
                                                delete next.departmentId;
                                                return next;
                                            });
                                        }}
                                    >
                                        <option value="">-- Select Department --</option>
                                        {filterHierarchyDepartments(departments).map(d => (
                                            <option key={d.id} value={d.id}>{d.name}</option>
                                        ))}
                                    </select>
                                    {formErrors.departmentId && <span className="pe-error-text">{formErrors.departmentId}</span>}
                                </div>
                            )}

                            {/* Team (if Team scope) */}
                            {createForm.scope === 'Team' && (
                                <div className="pe-form-group">
                                    <label htmlFor="new-rev-team">
                                        Target Team <span className="pe-req">*</span>
                                    </label>
                                    <select
                                        id="new-rev-team"
                                        value={createForm.teamId || ''}
                                        onChange={e => {
                                            const val = e.target.value;
                                            const found = teamsList.find(t => t.id === val);
                                            setCreateForm(prev => ({
                                                ...prev,
                                                teamId: val,
                                                departmentId: found?.departmentId || prev.departmentId
                                            }));
                                            setFormErrors(prev => {
                                                const next = { ...prev };
                                                delete next.teamId;
                                                return next;
                                            });
                                        }}
                                    >
                                        <option value="">-- Select Team --</option>
                                        {teamsList.map(t => {
                                            const count = t.memberCount ?? t.members?.length ?? 0;
                                            return (
                                                <option key={t.id} value={t.id}>
                                                    {t.name} ({count} {count === 1 ? 'member' : 'members'})
                                                </option>
                                            );
                                        })}
                                    </select>
                                    {formErrors.teamId && <span className="pe-error-text">{formErrors.teamId}</span>}
                                    {(() => {
                                        const currentTeam = teamsList.find(t => t.id === createForm.teamId);
                                        const count = currentTeam ? (currentTeam.memberCount ?? currentTeam.members?.length ?? 0) : null;
                                        if (createForm.teamId && count === 0) {
                                            return (
                                                <div className="pe-alert pe-alert-warning" role="alert" style={{ marginTop: '6px', fontSize: '12px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                                                    <AlertCircle size={14} />
                                                    <span>Selected team has 0 members. Team reviews require at least 1 member.</span>
                                                </div>
                                            );
                                        }
                                        return null;
                                    })()}
                                </div>
                            )}

                            {/* Individual Scope Filters & Employee Dropdown */}
                            {createForm.scope === 'Individual' && (
                                <>
                                    <div className="pe-form-row">
                                        <div className="pe-form-group">
                                            <label htmlFor="new-rev-indiv-dept">
                                                Filter by Department
                                            </label>
                                            <select
                                                id="new-rev-indiv-dept"
                                                value={createForm.departmentId || ''}
                                                onChange={e => {
                                                    const selectedDept = e.target.value;
                                                    setCreateForm(prev => {
                                                        const currentTeam = teamsList.find(t => t.id === prev.teamId);
                                                        const teamStillValid = !selectedDept || currentTeam?.departmentId === selectedDept;
                                                        return {
                                                            ...prev,
                                                            departmentId: selectedDept,
                                                            teamId: teamStillValid ? prev.teamId : '',
                                                            employeeId: ''
                                                        };
                                                    });
                                                    setFormErrors(prev => {
                                                        const next = { ...prev };
                                                        delete next.employeeId;
                                                        return next;
                                                    });
                                                }}
                                            >
                                                <option value="">-- All Departments --</option>
                                                {filterHierarchyDepartments(departments).map(d => (
                                                    <option key={d.id} value={d.id}>{d.name}</option>
                                                ))}
                                            </select>
                                        </div>

                                        <div className="pe-form-group">
                                            <label htmlFor="new-rev-indiv-team">
                                                Filter by Team
                                            </label>
                                            <select
                                                id="new-rev-indiv-team"
                                                value={createForm.teamId || ''}
                                                onChange={e => {
                                                    const selectedTeamId = e.target.value;
                                                    const teamObj = teamsList.find(t => t.id === selectedTeamId);
                                                    setCreateForm(prev => ({
                                                        ...prev,
                                                        teamId: selectedTeamId,
                                                        departmentId: teamObj?.departmentId || prev.departmentId,
                                                        employeeId: ''
                                                    }));
                                                    setFormErrors(prev => {
                                                        const next = { ...prev };
                                                        delete next.employeeId;
                                                        return next;
                                                    });
                                                }}
                                            >
                                                <option value="">-- All Teams --</option>
                                                {teamsList
                                                    .filter(t => !createForm.departmentId || t.departmentId === createForm.departmentId)
                                                    .map(t => (
                                                        <option key={t.id} value={t.id}>{t.name}</option>
                                                    ))}
                                            </select>
                                        </div>
                                    </div>

                                    <div className="pe-form-group">
                                        <label htmlFor="new-rev-emp">
                                            Target Employee <span className="pe-req">*</span>
                                        </label>
                                        <select
                                            id="new-rev-emp"
                                            value={createForm.employeeId || ''}
                                            onChange={e => {
                                                const selectedEmpId = e.target.value;
                                                const empObj = employeesList.find(emp => emp.id === selectedEmpId);
                                                setCreateForm(prev => ({
                                                    ...prev,
                                                    employeeId: selectedEmpId,
                                                    departmentId: prev.departmentId || empObj?.departmentId || undefined,
                                                    teamId: prev.teamId || empObj?.teamId || undefined
                                                }));
                                                setFormErrors(prev => {
                                                    const next = { ...prev };
                                                    delete next.employeeId;
                                                    return next;
                                                });
                                            }}
                                        >
                                            <option value="">-- Select Employee --</option>
                                            {filteredEmployees.map(emp => (
                                                <option key={emp.id} value={emp.id}>
                                                    {emp.fullName} ({emp.role || 'Staff'})
                                                </option>
                                            ))}
                                        </select>
                                        {formErrors.employeeId && <span className="pe-error-text">{formErrors.employeeId}</span>}
                                    </div>
                                </>
                            )}

                            {/* Date Range: Start and End */}
                            <div className="pe-form-row">
                                <div className="pe-form-group">
                                    <label htmlFor="new-rev-start">
                                        Period Start Date <span className="pe-req">*</span>
                                    </label>
                                    <input
                                        id="new-rev-start"
                                        type="date"
                                        value={createForm.periodStart}
                                        onChange={e => setCreateForm(prev => ({ ...prev, periodStart: e.target.value }))}
                                    />
                                    {formErrors.periodStart && <span className="pe-error-text">{formErrors.periodStart}</span>}
                                </div>
                                <div className="pe-form-group">
                                    <label htmlFor="new-rev-end">
                                        Period End Date <span className="pe-req">*</span>
                                    </label>
                                    <input
                                        id="new-rev-end"
                                        type="date"
                                        value={createForm.periodEnd}
                                        onChange={e => setCreateForm(prev => ({ ...prev, periodEnd: e.target.value }))}
                                    />
                                    {formErrors.periodEnd && <span className="pe-error-text">{formErrors.periodEnd}</span>}
                                </div>
                            </div>

                            {/* Modal Actions */}
                            <div className="pe-modal-footer">
                                <button
                                    type="button"
                                    className="pe-btn pe-btn-secondary"
                                    onClick={() => setIsCreateModalOpen(false)}
                                    disabled={isCreating}
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    className="pe-btn pe-btn-primary"
                                    disabled={isCreating}
                                >
                                    {isCreating ? (
                                        <>
                                            <Loader2 className="pe-spinner" size={14} /> Creating...
                                        </>
                                    ) : (
                                        'Create Review Cycle'
                                    )}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}
        </div>
    );
};
