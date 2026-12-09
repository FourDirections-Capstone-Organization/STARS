import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
    Loader2,
    AlertCircle,
    UserX,
    RotateCcw,
    ArrowLeft,
    RefreshCw,
    ShieldAlert
} from 'lucide-react';
import employeeDashboardService, {
    EmployeeDashboardData,
    EmployeeTaskItem
} from '../../../../services/employeeDashboardService';
import EmployeeHeader from './EmployeeHeader';
import EmployeeCharts from './EmployeeCharts';
import EmployeeTaskLists, { TaskListTab, canEmployeeCreateTasks } from './EmployeeTaskLists';
import './EmployeeDashboard.css';

// ── Types & Interfaces ────────────────────────────────────────────────────────

export interface EmployeeDashboardProps {
    /**
     * Unique identifier (GUID or string) of the employee to inspect.
     * If omitted, the component falls back to checking window query parameters (?employeeId=...).
     */
    employeeId?: string;

    /**
     * Optional callback invoked when the user clicks "Back to Org Structure".
     */
    onBack?: () => void;

    /**
     * Optional callback invoked when a task row is clicked in the task lists.
     */
    onTaskClick?: (task: EmployeeTaskItem) => void;

    /**
     * Optional initial task list tab ('assigned' | 'created'). Defaults to 'assigned'.
     */
    initialTab?: TaskListTab;

    /**
     * Optional custom CSS class name for the root container.
     */
    className?: string;
}

// ── Skeleton Loader Subcomponent ──────────────────────────────────────────────

export function EmployeeDashboardSkeleton({ onBack }: { onBack?: () => void }) {
    return (
        <div className="ed-dashboard-container ed-loading-container" data-testid="employee-dashboard-loading">
            {/* Top Navigation Skeleton */}
            <div className="ed-skeleton-nav">
                {onBack && (
                    <button
                        type="button"
                        className="ed-btn ed-btn-ghost ed-back-btn"
                        onClick={onBack}
                        aria-label="Back to Org Structure"
                    >
                        <ArrowLeft size={16} />
                        <span>Back to Org Structure</span>
                    </button>
                )}
                <div className="ed-loading-indicator">
                    <Loader2 size={18} className="ed-spin-icon" />
                    <span>Loading employee profile & metrics...</span>
                </div>
            </div>

            {/* Profile Hero & Supervisor Skeleton */}
            <div className="ed-skeleton-hero-card">
                <div className="ed-skeleton-avatar ed-skeleton" />
                <div className="ed-skeleton-profile-lines">
                    <div className="ed-skeleton ed-skeleton-title" />
                    <div className="ed-skeleton ed-skeleton-subtitle" />
                    <div className="ed-skeleton-badges">
                        <div className="ed-skeleton ed-skeleton-pill" />
                        <div className="ed-skeleton ed-skeleton-pill" />
                        <div className="ed-skeleton ed-skeleton-pill" />
                    </div>
                </div>
                <div className="ed-skeleton-reports-to ed-skeleton" />
            </div>

            {/* KPI Cards Skeleton */}
            <div className="ed-skeleton-kpi-grid">
                <div className="ed-skeleton-kpi-card ed-skeleton" />
                <div className="ed-skeleton-kpi-card ed-skeleton" />
                <div className="ed-skeleton-kpi-card ed-skeleton" />
                <div className="ed-skeleton-kpi-card ed-skeleton" />
            </div>

            {/* Visual Analytics Charts Skeleton */}
            <div className="ed-skeleton-charts-grid">
                <div className="ed-skeleton-chart-card ed-skeleton" />
                <div className="ed-skeleton-chart-card ed-skeleton" />
                <div className="ed-skeleton-chart-card ed-skeleton" />
                <div className="ed-skeleton-chart-card ed-skeleton" />
            </div>

            {/* Task Lists Skeleton */}
            <div className="ed-skeleton-tasks-card ed-skeleton" />
        </div>
    );
}

// ── Main Component Implementation ─────────────────────────────────────────────

export default function EmployeeDashboard({
    employeeId: propEmployeeId,
    onBack,
    onTaskClick,
    initialTab = 'assigned',
    className = ''
}: EmployeeDashboardProps) {
    // ── Resolve Employee ID (prop > URL search param fallback) ────────────────
    const resolvedEmployeeId = useMemo(() => {
        if (propEmployeeId && propEmployeeId.trim()) {
            return propEmployeeId.trim();
        }
        if (typeof window !== 'undefined' && window.location && window.location.search) {
            try {
                const params = new URLSearchParams(window.location.search);
                const queryId = params.get('employeeId');
                if (queryId && queryId.trim()) {
                    return queryId.trim();
                }
            } catch {
                // Ignore URL parsing errors in non-browser environments
            }
        }
        return '';
    }, [propEmployeeId]);

    // ── Internal Component States ─────────────────────────────────────────────
    const [data, setData] = useState<EmployeeDashboardData | null>(null);
    const [isLoading, setIsLoading] = useState<boolean>(true);
    const [error, setError] = useState<string | null>(null);
    const [isNotFound, setIsNotFound] = useState<boolean>(false);
    const [isUnauthorized, setIsUnauthorized] = useState<boolean>(false);
    const [isInvalidId, setIsInvalidId] = useState<boolean>(false);
    const [activeTab, setActiveTab] = useState<TaskListTab>(initialTab);
    const [refreshIndex, setRefreshIndex] = useState<number>(0);

    // ── Data Fetching Lifecycle ───────────────────────────────────────────────
    const fetchDashboard = useCallback(async (id: string) => {
        if (!id) {
            setIsNotFound(true);
            setIsUnauthorized(false);
            setIsInvalidId(false);
            setError('No employee identifier provided.');
            setIsLoading(false);
            setData(null);
            return;
        }

        setIsLoading(true);
        setError(null);
        setIsNotFound(false);
        setIsUnauthorized(false);
        setIsInvalidId(false);

        try {
            const result = await employeeDashboardService.getEmployeeDashboard(id);
            if (!result || !result.employeeId) {
                setIsNotFound(true);
                setError('Employee record not found in the organizational structure.');
                setData(null);
            } else {
                setData(result);
                setIsNotFound(false);
                setIsUnauthorized(false);
                setIsInvalidId(false);
                setError(null);
            }
        } catch (err: any) {
            const status = err?.response?.status;
            const message = err?.response?.data?.message || err?.message || 'Failed to load employee dashboard data.';

            if (status === 401 || status === 403 || /unauthorized|forbidden|access denied|permission/i.test(message)) {
                setIsUnauthorized(true);
                setError(
                    status === 403 || /forbidden|permission/i.test(message)
                        ? 'You do not have permission to view this employee dashboard. Only Managers or the assigned Coordinator can access this organizational overview.'
                        : 'Your session has expired or you are unauthorized. Please log in again.'
                );
            } else if (status === 400 || /guid|uuid|invalid\s*(guid|id|identifier|format)|malformed/i.test(message)) {
                setIsInvalidId(true);
                setError(message || 'The provided employee identifier is invalid. Please return to the organizational chart and select an employee.');
            } else if (status === 404 || /not\s*found/i.test(message)) {
                setIsNotFound(true);
                setError(message);
            } else {
                setError(message);
            }
            setData(null);
        } finally {
            setIsLoading(false);
        }
    }, []);

    useEffect(() => {
        fetchDashboard(resolvedEmployeeId);
    }, [resolvedEmployeeId, refreshIndex, fetchDashboard]);

    // Ensure operational staff cannot stay on 'created' tab
    const canCreate = useMemo(() => {
        return data ? canEmployeeCreateTasks(data.role) : false;
    }, [data]);

    useEffect(() => {
        if (data && !canCreate && activeTab === 'created') {
            setActiveTab('assigned');
        }
    }, [data, canCreate, activeTab]);

    // ── Handlers ──────────────────────────────────────────────────────────────
    const handleRefresh = useCallback(() => {
        setRefreshIndex(prev => prev + 1);
    }, []);

    const handleRetry = useCallback(() => {
        fetchDashboard(resolvedEmployeeId);
    }, [fetchDashboard, resolvedEmployeeId]);

    // ── 1. Loading State ───────────────────────────────────────────────────────
    if (isLoading) {
        return <EmployeeDashboardSkeleton onBack={onBack} />;
    }

    // ── 2a. Unauthorized State ─────────────────────────────────────────────────
    if (isUnauthorized) {
        return (
            <div className={`ed-dashboard-container ${className}`} data-testid="employee-dashboard-unauthorized">
                <div className="ed-state-card ed-unauthorized-card">
                    <div className="ed-state-icon-wrapper ed-unauthorized-icon">
                        <ShieldAlert size={44} strokeWidth={1.8} />
                    </div>
                    <h2 className="ed-state-title">Access Restricted</h2>
                    <p className="ed-state-description">
                        {error || 'You do not have permission to view this employee dashboard. Only Managers or the assigned Coordinator can access this organizational overview.'}
                    </p>
                    <div className="ed-state-actions">
                        {onBack && (
                            <button
                                type="button"
                                className="ed-btn ed-btn-primary"
                                onClick={onBack}
                                data-testid="employee-dashboard-unauthorized-back-btn"
                            >
                                <ArrowLeft size={16} />
                                <span>Return to Org Structure</span>
                            </button>
                        )}
                        <button
                            type="button"
                            className="ed-btn ed-btn-secondary"
                            onClick={handleRetry}
                            data-testid="employee-dashboard-unauthorized-retry-btn"
                        >
                            <RotateCcw size={16} />
                            <span>Retry</span>
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    // ── 2b. Invalid GUID / Identifier State ───────────────────────────────────
    if (isInvalidId) {
        return (
            <div className={`ed-dashboard-container ${className}`} data-testid="employee-dashboard-invalid-id">
                <div className="ed-state-card ed-invalid-card">
                    <div className="ed-state-icon-wrapper ed-invalid-icon">
                        <AlertCircle size={44} strokeWidth={1.8} />
                    </div>
                    <h2 className="ed-state-title">Invalid Employee Identifier</h2>
                    <p className="ed-state-description">
                        {error || 'The employee identifier specified in the URL is invalid. Please return to the organizational chart and select an employee.'}
                    </p>
                    <div className="ed-state-actions">
                        {onBack && (
                            <button
                                type="button"
                                className="ed-btn ed-btn-primary"
                                onClick={onBack}
                                data-testid="employee-dashboard-invalid-back-btn"
                            >
                                <ArrowLeft size={16} />
                                <span>Return to Org Structure</span>
                            </button>
                        )}
                        <button
                            type="button"
                            className="ed-btn ed-btn-secondary"
                            onClick={handleRetry}
                            data-testid="employee-dashboard-invalid-retry-btn"
                        >
                            <RotateCcw size={16} />
                            <span>Retry Search</span>
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    // ── 2c. Not Found State ────────────────────────────────────────────────────
    if (isNotFound) {
        return (
            <div className={`ed-dashboard-container ${className}`} data-testid="employee-dashboard-not-found">
                <div className="ed-state-card ed-not-found-card">
                    <div className="ed-state-icon-wrapper ed-not-found-icon">
                        <UserX size={44} strokeWidth={1.8} />
                    </div>
                    <h2 className="ed-state-title">Employee Not Found</h2>
                    <p className="ed-state-description">
                        {error || 'The requested employee profile does not exist or has been removed from the organizational directory.'}
                    </p>
                    <div className="ed-state-actions">
                        {onBack && (
                            <button
                                type="button"
                                className="ed-btn ed-btn-primary"
                                onClick={onBack}
                                data-testid="employee-dashboard-not-found-back-btn"
                            >
                                <ArrowLeft size={16} />
                                <span>Return to Org Structure</span>
                            </button>
                        )}
                        <button
                            type="button"
                            className="ed-btn ed-btn-secondary"
                            onClick={handleRetry}
                            data-testid="employee-dashboard-not-found-retry-btn"
                        >
                            <RotateCcw size={16} />
                            <span>Retry Search</span>
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    // ── 3. Error Banner / State ───────────────────────────────────────────────
    if (error && !data) {
        return (
            <div className={`ed-dashboard-container ${className}`} data-testid="employee-dashboard-error">
                <div className="ed-state-card ed-error-card">
                    <div className="ed-state-icon-wrapper ed-error-icon">
                        <AlertCircle size={44} strokeWidth={1.8} />
                    </div>
                    <h2 className="ed-state-title">Unable to Load Dashboard</h2>
                    <p className="ed-state-description">
                        {error}
                    </p>
                    <div className="ed-state-actions">
                        {onBack && (
                            <button
                                type="button"
                                className="ed-btn ed-btn-secondary"
                                onClick={onBack}
                                data-testid="employee-dashboard-error-back-btn"
                            >
                                <ArrowLeft size={16} />
                                <span>Return to Org Structure</span>
                            </button>
                        )}
                        <button
                            type="button"
                            className="ed-btn ed-btn-primary"
                            onClick={handleRetry}
                            data-testid="employee-dashboard-retry-btn"
                        >
                            <RefreshCw size={16} />
                            <span>Retry Request</span>
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    // ── 4. Main Loaded Dashboard ───────────────────────────────────────────────
    if (!data) {
        return null;
    }

    return (
        <div
            className={`ed-dashboard-container ${className}`}
            data-testid="employee-dashboard"
        >
            {/* 1. Profile Header, Supervisor Reports To & KPI Summary Cards */}
            <EmployeeHeader
                data={data}
                onBack={onBack}
                onRefresh={handleRefresh}
                isLoading={isLoading}
            />

            {/* 1b. Deactivated Personnel Account Notice Banner */}
            {!data.isActive && (
                <div
                    className="ed-deactivated-banner"
                    role="alert"
                    data-testid="ed-deactivated-banner"
                >
                    <ShieldAlert size={20} className="ed-deactivated-banner-icon" />
                    <div className="ed-deactivated-banner-content">
                        <h4 className="ed-deactivated-banner-title">Deactivated Personnel Account</h4>
                        <p className="ed-deactivated-banner-desc">
                            This employee account is deactivated. Historical task records, workload metrics, and reporting lines are preserved for managerial auditing and oversight.
                        </p>
                    </div>
                </div>
            )}

            {/* 2. Two-Column Split Body: Analytics (Left) + Task Lists (Right) */}
            <div className="ed-split-body">
                <section
                    className="ed-analytics-section"
                    aria-label="Employee Task Analytics"
                    data-testid="employee-dashboard-analytics-section"
                >
                    <div className="ed-section-header">
                        <h3 className="ed-section-title">Performance & Workload Analytics</h3>
                        <span className="ed-section-subtitle">
                            Aggregated metrics based on assigned & created tasks
                        </span>
                    </div>
                    <EmployeeCharts data={data} />
                </section>

                <section
                    className="ed-tasks-section"
                    aria-label="Employee Task Registry"
                    data-testid="employee-dashboard-tasks-section"
                >
                    <EmployeeTaskLists
                        employeeId={data.employeeId}
                        employeeName={data.fullName}
                        employeeRole={data.role}
                        activeTab={activeTab}
                        onTabChange={setActiveTab}
                        onTaskClick={onTaskClick}
                        onRefresh={handleRefresh}
                    />
                </section>
            </div>
        </div>
    );
}
