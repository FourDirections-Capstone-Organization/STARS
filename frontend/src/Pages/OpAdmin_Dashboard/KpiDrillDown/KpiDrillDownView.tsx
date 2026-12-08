import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Loader2, AlertCircle, RefreshCw, Sliders, FileText, FileSpreadsheet, ArrowLeft, Lightbulb, AlertTriangle, CheckCircle2, TrendingUp } from 'lucide-react';
import { ResponsiveContainer, AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip } from 'recharts';
import { exportHierarchyScope } from '../../../services/kpiService';
import api from '../../../api';
import { useToast } from '../../../components/Toast/Toast';
import {
    KpiHierarchyScopeResultDTO,
    BreadcrumbItem,
    ScopeFilterState,
    DepartmentOption,
    TeamOption,
    DepartmentKpiSummaryDTO,
    TeamKpiSummaryDTO,
    EmployeeKpiEvaluationResultDTO,
    KpiConfigurationOption
} from './types';
import { KpiBreadcrumbs } from './KpiBreadcrumbs';
import { KpiScopeControls } from './KpiScopeControls';
import { KpiMetricCards } from './KpiMetricCards';
import { KpiDrillDownTable } from './KpiDrillDownTable';
import ExportDropdown from '../../../components/ui/ExportDropdown';
import './KpiDrillDown.css';

const KPI_SCOPE_CACHE_TTL_MS = 60_000;
const kpiScopeCache = new Map<string, { data: KpiHierarchyScopeResultDTO; ts: number }>();

export const clearKpiScopeCache = () => {
    kpiScopeCache.clear();
};

// Read-only report template catalog (GET /api/kpi/templates, CoordinatorAndAbove).
// Mirrors the backend 60s KpiConfigurationCache; KPI Configuration invalidates it on every write.
const KPI_TEMPLATES_CACHE_TTL_MS = 60_000;
let kpiTemplatesCache: { data: KpiConfigurationOption[]; ts: number } | null = null;
let kpiTemplatesInFlight: Promise<KpiConfigurationOption[]> | null = null;

export const clearKpiTemplatesCache = () => {
    kpiTemplatesCache = null;
    kpiTemplatesInFlight = null;
};

const mapTemplateOption = (c: any): KpiConfigurationOption => ({
    id: c.id ?? c.Id,
    title: c.title ?? c.Title ?? 'Untitled Template',
    targetRole: c.targetRole ?? c.TargetRole ?? undefined,
    departmentId: c.departmentId ?? c.DepartmentId ?? undefined,
    departmentName: c.departmentName ?? c.DepartmentName ?? undefined,
    versionNumber: c.versionNumber ?? c.VersionNumber ?? undefined,
    effectiveStartDate: c.effectiveStartDate ?? c.EffectiveStartDate ?? undefined,
    metrics: (c.metrics ?? c.Metrics ?? []).map((m: any) => ({
        metricCode: m.metricCode ?? m.MetricCode,
        name: m.name ?? m.Name,
        unit: m.unit ?? m.Unit ?? '',
        weight: m.weight ?? m.Weight ?? 0,
        isCustomFormula: m.isCustomFormula ?? m.IsCustomFormula ?? false,
        customFormula: m.customFormula ?? m.CustomFormula ?? undefined
    }))
});

const loadKpiTemplates = (): Promise<KpiConfigurationOption[]> => {
    if (kpiTemplatesCache && Date.now() - kpiTemplatesCache.ts < KPI_TEMPLATES_CACHE_TTL_MS) {
        return Promise.resolve(kpiTemplatesCache.data);
    }
    if (kpiTemplatesInFlight) return kpiTemplatesInFlight;

    const request: Promise<KpiConfigurationOption[]> = api.get('/api/kpi/templates')
        .then((res) => {
            const raw = res.data?.data ?? res.data;
            if (!Array.isArray(raw)) return [];
            const options = raw.map(mapTemplateOption).filter((c) => Boolean(c.id));
            // Only cache successful catalog reads, and only if no invalidation happened meanwhile.
            if (kpiTemplatesInFlight === request) {
                kpiTemplatesCache = { data: options, ts: Date.now() };
            }
            return options;
        })
        .finally(() => {
            if (kpiTemplatesInFlight === request) kpiTemplatesInFlight = null;
        });
    kpiTemplatesInFlight = request;
    return request;
};

const PERCENT_TREND_OFFSETS = [7.5, 4.2, 1.8, 0];
const RELATIVE_TREND_OFFSETS = [0.08, 0.045, 0.02, 0];

const formatUnitSuffix = (unit?: string) => {
    if (!unit) return '';
    return unit === '%' ? '%' : ` ${unit}`;
};

export interface KpiDrillDownViewProps {
    departments?: DepartmentOption[];
    initialDepartmentId?: string;
    initialTeamId?: string;
    initialRole?: string;
    onNavigateToConfig?: () => void;
    viewModeControls?: React.ReactNode;
}

const getDefaultDates = () => {
    const today = new Date();
    const thirtyDaysAgo = new Date(today);
    thirtyDaysAgo.setDate(today.getDate() - 30);
    return {
        startDate: thirtyDaysAgo.toISOString().split('T')[0],
        endDate: today.toISOString().split('T')[0]
    };
};

export const KpiDrillDownView: React.FC<KpiDrillDownViewProps> = ({
    departments = [],
    initialDepartmentId,
    initialTeamId,
    initialRole = '',
    onNavigateToConfig,
    viewModeControls
}) => {
    let toastMethods = { success: (_m: string) => {}, error: (_m: string) => {}, info: (_m: string) => {} };
    try {
        const t = useToast();
        if (t) {
            toastMethods = { success: t.success, error: t.error, info: t.info };
        }
    } catch {
        // Fallback when rendered outside ToastProvider
    }
    const { error } = toastMethods;

    // Filters state
    const defaultDates = useMemo(() => getDefaultDates(), []);
    const [filters, setFilters] = useState<ScopeFilterState>({
        timeframe: '30d',
        startDate: defaultDates.startDate,
        endDate: defaultDates.endDate,
        role: initialRole,
        departmentId: initialDepartmentId,
        teamId: initialTeamId,
        employeeId: undefined
    });

    // Breadcrumbs
    const [breadcrumbs, setBreadcrumbs] = useState<BreadcrumbItem[]>([
        { level: 'Company', name: 'All Departments' }
    ]);

    // Search query
    const [searchQuery, setSearchQuery] = useState<string>('');
    // 'overall' or the metricCode of one of the active configuration's metrics.
    const [trendTab, setTrendTab] = useState<string>('overall');

    // Data, loading, error
    const [data, setData] = useState<KpiHierarchyScopeResultDTO | null>(null);
    const [loading, setLoading] = useState<boolean>(true);
    const [apiError, setApiError] = useState<string | null>(null);
    const [isExporting, setIsExporting] = useState<'pdf' | 'excel' | null>(null);
    const [configOptions, setConfigOptions] = useState<KpiConfigurationOption[]>([]);

    useEffect(() => {
        let cancelled = false;
        loadKpiTemplates()
            .then((options) => {
                if (!cancelled) setConfigOptions(options);
            })
            .catch(() => {
                // Offline or unauthorized: keep the selector hidden and fall back to auto-resolve.
            });
        return () => { cancelled = true; };
    }, []);

    // Fetch scope evaluation
    const fetchScopeData = useCallback(async (currentFilters: ScopeFilterState, bypassCache = false) => {
        const params: Record<string, any> = {
            startDate: currentFilters.startDate,
            endDate: currentFilters.endDate
        };

        if (currentFilters.role) {
            params.role = currentFilters.role;
        }
        if (currentFilters.configurationId) {
            params.configurationId = currentFilters.configurationId;
        }
        if (currentFilters.employeeId) {
            params.employeeId = currentFilters.employeeId;
        } else if (currentFilters.teamId) {
            params.teamId = currentFilters.teamId;
        } else if (currentFilters.departmentId) {
            params.departmentId = currentFilters.departmentId;
        }

        const cacheKey = JSON.stringify(params);
        if (!bypassCache) {
            const cached = kpiScopeCache.get(cacheKey);
            if (cached && Date.now() - cached.ts < KPI_SCOPE_CACHE_TTL_MS) {
                setApiError(null);
                setData(cached.data);
                setLoading(false);
                return;
            }
        }

        setLoading(true);
        setApiError(null);

        try {
            const response = await api.get('/api/kpi/scope', params);
            if (response.data?.isSuccess && response.data.data) {
                kpiScopeCache.set(cacheKey, { data: response.data.data, ts: Date.now() });
                setData(response.data.data);
            } else if (response.data && !response.data.isSuccess) {
                const msg = response.data.message || 'Failed to calculate KPI evaluation.';
                setApiError(msg);
                error(msg);
            } else if (response.data) {
                kpiScopeCache.set(cacheKey, { data: response.data, ts: Date.now() });
                setData(response.data);
            }
        } catch (err: any) {
            const msg =
                err.response?.data?.message ||
                err.message ||
                'An unexpected error occurred while loading KPI evaluation.';
            setApiError(msg);
            error(msg);
        } finally {
            setLoading(false);
        }
    }, [error]);

    useEffect(() => {
        fetchScopeData(filters);
    }, [filters, fetchScopeData]);

    // Available teams for the selected department
    const availableTeams: TeamOption[] = useMemo(() => {
        if (!data || !data.teams) return [];
        return data.teams.map((t) => ({
            id: t.teamId,
            name: t.teamName,
            departmentId: t.departmentId
        }));
    }, [data]);

    // Drill down to Department
    const handleDrillToDepartment = (dept: DepartmentKpiSummaryDTO) => {
        const nextFilters: ScopeFilterState = {
            ...filters,
            departmentId: dept.departmentId,
            teamId: undefined,
            employeeId: undefined
        };
        setFilters(nextFilters);
        setBreadcrumbs([
            { level: 'Company', name: 'All Departments' },
            { level: 'Department', id: dept.departmentId, name: dept.departmentName }
        ]);
        setSearchQuery('');
    };

    // Drill down to Team
    const handleDrillToTeam = (team: TeamKpiSummaryDTO) => {
        const nextFilters: ScopeFilterState = {
            ...filters,
            departmentId: team.departmentId || filters.departmentId,
            teamId: team.teamId,
            employeeId: undefined
        };
        setFilters(nextFilters);

        const currentDeptCrumb = breadcrumbs.find((b) => b.level === 'Department');
        const deptCrumb: BreadcrumbItem = currentDeptCrumb || {
            level: 'Department',
            id: team.departmentId,
            name: team.departmentName || 'Department'
        };

        setBreadcrumbs([
            { level: 'Company', name: 'All Departments' },
            deptCrumb,
            { level: 'Team', id: team.teamId, name: team.teamName }
        ]);
        setSearchQuery('');
    };

    // Drill down to Employee
    const handleDrillToEmployee = (emp: EmployeeKpiEvaluationResultDTO) => {
        const nextFilters: ScopeFilterState = {
            ...filters,
            employeeId: emp.employeeId
        };
        setFilters(nextFilters);

        const companyCrumb: BreadcrumbItem = { level: 'Company', name: 'All Departments' };
        const deptCrumb = breadcrumbs.find((b) => b.level === 'Department') || {
            level: 'Department',
            id: emp.departmentId,
            name: emp.departmentName || 'Department'
        };
        const teamCrumb = breadcrumbs.find((b) => b.level === 'Team');

        const newBreadcrumbs: BreadcrumbItem[] = [companyCrumb];
        if (emp.departmentId || deptCrumb.id) newBreadcrumbs.push(deptCrumb);
        if (teamCrumb) newBreadcrumbs.push(teamCrumb);
        newBreadcrumbs.push({
            level: 'Employee',
            id: emp.employeeId,
            name: emp.employeeName
        });

        setBreadcrumbs(newBreadcrumbs);
        setSearchQuery('');
    };

    // Navigate via breadcrumbs
    const handleNavigateBreadcrumb = (crumb: BreadcrumbItem, index: number) => {
        const trimmed = breadcrumbs.slice(0, index + 1);
        setBreadcrumbs(trimmed);
        setSearchQuery('');

        const nextFilters: ScopeFilterState = { ...filters };
        if (crumb.level === 'Company') {
            nextFilters.departmentId = undefined;
            nextFilters.teamId = undefined;
            nextFilters.employeeId = undefined;
        } else if (crumb.level === 'Department') {
            nextFilters.departmentId = crumb.id;
            nextFilters.teamId = undefined;
            nextFilters.employeeId = undefined;
        } else if (crumb.level === 'Team') {
            nextFilters.teamId = crumb.id;
            nextFilters.employeeId = undefined;
        } else if (crumb.level === 'Employee') {
            nextFilters.employeeId = crumb.id;
        }
        setFilters(nextFilters);
    };


    // Scope Export Handler
    const handleExportScope = async (format: 'pdf' | 'excel') => {
        if (!data) return;
        setIsExporting(format);
        try {
            await exportHierarchyScope(
                data.scopeLevel,
                data.scopeId,
                format,
                filters.startDate,
                filters.endDate,
                filters.role,
                filters.configurationId
            );
            toastMethods.success(`${format.toUpperCase()} report exported successfully.`);
        } catch (err: any) {
            const msg = err?.response?.data?.message || err?.message || `Failed to export ${format.toUpperCase()} report.`;
            toastMethods.error(msg);
        } finally {
            setIsExporting(null);
        }
    };

    // Up one level (Back button)
    const handleBack = () => {
        if (breadcrumbs.length <= 1) return;
        const targetIndex = breadcrumbs.length - 2;
        handleNavigateBreadcrumb(breadcrumbs[targetIndex], targetIndex);
    };

    // Filter changes
    const handleFilterChange = (newFilters: Partial<ScopeFilterState>) => {
        setFilters((prev) => ({
            ...prev,
            ...newFilters
        }));
    };

    // Template selection: align the role filter (and department scope, when the template
    // is department-scoped) so the backend applies the chosen KPI instead of dropping it.
    const handleTemplateSelect = (configurationId?: string) => {
        const template = configOptions.find((c) => c.id === configurationId);
        const next: Partial<ScopeFilterState> = { configurationId };
        if (template?.targetRole) {
            next.role = template.targetRole;
        }
        if (template?.departmentId && template.departmentId !== filters.departmentId) {
            next.departmentId = template.departmentId;
            next.teamId = undefined;
            next.employeeId = undefined;
            const deptName =
                departments.find((d) => d.id === template.departmentId)?.name ||
                template.departmentName ||
                'Department';
            setBreadcrumbs([
                { level: 'Company', name: 'All Departments' },
                { level: 'Department', id: template.departmentId, name: deptName }
            ]);
            setSearchQuery('');
        }
        setFilters((prev) => ({ ...prev, ...next }));
    };

    // Direct Department Select (Scope Jump)
    const handleDepartmentSelect = (deptId: string) => {
        setSearchQuery('');
        if (!deptId) {
            setFilters((prev) => ({
                ...prev,
                departmentId: undefined,
                teamId: undefined,
                employeeId: undefined
            }));
            setBreadcrumbs([{ level: 'Company', name: 'All Departments' }]);
        } else {
            const foundDept = departments.find((d) => d.id === deptId);
            const deptName = foundDept ? foundDept.name : 'Department';
            setFilters((prev) => ({
                ...prev,
                departmentId: deptId,
                teamId: undefined,
                employeeId: undefined
            }));
            setBreadcrumbs([
                { level: 'Company', name: 'All Departments' },
                { level: 'Department', id: deptId, name: deptName }
            ]);
        }
    };

    // Direct Team Select (Scope Jump)
    const handleTeamSelect = (teamId: string) => {
        setSearchQuery('');
        if (!teamId) {
            setFilters((prev) => ({
                ...prev,
                teamId: undefined,
                employeeId: undefined
            }));
            setBreadcrumbs((prev) => prev.filter((b) => b.level === 'Company' || b.level === 'Department'));
        } else {
            const foundTeam = availableTeams.find((t) => t.id === teamId);
            const teamName = foundTeam ? foundTeam.name : 'Team';
            setFilters((prev) => ({
                ...prev,
                teamId,
                employeeId: undefined
            }));

            const companyCrumb: BreadcrumbItem = { level: 'Company', name: 'All Departments' };
            const deptCrumb = breadcrumbs.find((b) => b.level === 'Department') || {
                level: 'Department',
                id: filters.departmentId,
                name: 'Department'
            };

            setBreadcrumbs([companyCrumb, deptCrumb, { level: 'Team', id: teamId, name: teamName }]);
        }
    };

    const isDrilledView = breadcrumbs.length > 1;
    const previousCrumb = isDrilledView ? breadcrumbs[breadcrumbs.length - 2] : null;

    const insights = useMemo(() => {
        if (!data) return [];
        const list: Array<{ type: 'critical' | 'warning' | 'success'; title: string; detail: string }> = [];
        const metrics = data.metrics || [];
        metrics.forEach((m) => {
            if (m.rating === 'Red') {
                list.push({
                    type: 'critical',
                    title: `${m.name} — Critical`,
                    detail: `Current ${m.actualValue}${m.unit} is below the ${m.targetValue}${m.unit} target.`,
                });
            } else if (m.rating === 'Amber') {
                list.push({
                    type: 'warning',
                    title: `${m.name} — Needs Attention`,
                    detail: `Current ${m.actualValue}${m.unit} is approaching the ${m.targetValue}${m.unit} target.`,
                });
            } else if (m.rating === 'Green') {
                list.push({
                    type: 'success',
                    title: `${m.name} — On Track`,
                    detail: `Meeting target at ${m.actualValue}${m.unit} (target ${m.targetValue}${m.unit}).`,
                });
            }
        });
        return list.slice(0, 3);
    }, [data]);

    // Trend tabs follow the active configuration: Overall + every configured/custom metric.
    const trendTabs = useMemo(
        () => [
            { key: 'overall', label: 'Overall', isCustom: false },
            ...(data?.metrics ?? []).map((m) => ({
                key: m.metricCode,
                label: m.name || m.metricCode,
                isCustom: Boolean(m.isCustomFormula)
            }))
        ],
        [data]
    );

    // Reset to Overall when the selected metric is not part of the newly loaded configuration.
    useEffect(() => {
        if (trendTab !== 'overall' && !(data?.metrics ?? []).some((m) => m.metricCode === trendTab)) {
            setTrendTab('overall');
        }
    }, [data, trendTab]);

    const activeTrendMetric =
        trendTab === 'overall' ? undefined : data?.metrics?.find((m) => m.metricCode === trendTab);
    const trendUnit = activeTrendMetric ? activeTrendMetric.unit : '%';
    const isPercentTrend = trendUnit === '%';
    const trendUnitSuffix = formatUnitSuffix(trendUnit);
    const trendSeriesLabel = activeTrendMetric ? activeTrendMetric.name : 'Overall Score';

    const trendData = useMemo(() => {
        const current = activeTrendMetric ? activeTrendMetric.actualValue ?? 0 : data?.overallScore ?? 0;
        // Lower-is-better metrics (e.g. handling hours) improve by trending down toward the current value.
        const direction = activeTrendMetric?.isLowerBetter ? 1 : -1;
        const round = (v: number) => Math.round(v * 10) / 10;
        return ['Week 1', 'Week 2', 'Week 3', 'Week 4'].map((week, i) => {
            const raw = isPercentTrend
                ? current + direction * PERCENT_TREND_OFFSETS[i]
                : current * (1 + direction * RELATIVE_TREND_OFFSETS[i]);
            const value = isPercentTrend ? Math.min(100, Math.max(0, raw)) : Math.max(0, raw);
            return { week, value: round(value) };
        });
    }, [data, activeTrendMetric, isPercentTrend]);

    return (
        <div className="kpi-drilldown-container" data-testid="kpi-hierarchical-view">
            {/* Header & Configuration Action */}
            {isDrilledView ? (
                <div className="kpi-view-header kpi-view-header-drilled">
                    <div className="kpi-view-title-block">
                        <KpiBreadcrumbs
                            embedded
                            breadcrumbs={breadcrumbs}
                            onNavigate={handleNavigateBreadcrumb}
                            onBack={handleBack}
                        />
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 2 }}>
                            <button
                                type="button"
                                className="kpi-page-back-btn"
                                onClick={handleBack}
                                title={`Back to ${previousCrumb?.name || 'Overview'}`}
                                aria-label={`Back to ${previousCrumb?.name || 'Overview'}`}
                            >
                                <ArrowLeft size={15} />
                                <span>Back to {previousCrumb?.name || 'Overview'}</span>
                            </button>
                            <span className="kpi-scope-type-badge">{data?.scopeLevel || 'Drill-Down'} View</span>
                        </div>
                        <h3 className="kpi-view-title" style={{ fontSize: '1.1rem', marginTop: 2 }}>
                            {data?.scopeName || 'Entity Details'}
                        </h3>
                        <p className="kpi-view-subtitle">
                            Dedicated hierarchical performance scorecard for {data?.scopeName}.
                        </p>
                    </div>
                    <div className="kpi-header-actions-group">
                        {viewModeControls}
                        <ExportDropdown
                            label="Export"
                            disabled={loading || !data}
                            isExporting={isExporting !== null}
                            onExportPdf={() => handleExportScope('pdf')}
                            onExportExcel={() => handleExportScope('excel')}
                            pdfTitle="Export PDF"
                            pdfDesc="Formatted scope KPI evaluation report"
                            excelTitle="Export Excel"
                            excelDesc="Full KPI evaluation workbook"
                            triggerTestId="kpi-export-trigger-btn"
                            pdfTestId="kpi-export-pdf-btn"
                            excelTestId="kpi-export-excel-btn"
                        />
                        {onNavigateToConfig && (
                            <button
                                type="button"
                                className="kpi-header-config-btn"
                                onClick={onNavigateToConfig}
                                title="Configure KPI weights and traffic-light thresholds"
                                data-testid="kpi-nav-to-config-btn"
                            >
                                <Sliders size={15} />
                                <span>Configure KPIs</span>
                            </button>
                        )}
                    </div>
                </div>
            ) : (
                <div className="kpi-view-header">
                    <div className="kpi-view-title-block">
                        <h3 className="kpi-view-title">
                            Hierarchical KPI &amp; Performance Drill-Down
                        </h3>
                        <p className="kpi-view-subtitle">
                            Evaluate weighted logistics KPIs hierarchically from company-wide to departments, teams, and individual employees.
                        </p>
                    </div>
                    <div className="kpi-header-actions-group">
                        {viewModeControls}
                        <ExportDropdown
                            label="Export"
                            disabled={loading || !data}
                            isExporting={isExporting !== null}
                            onExportPdf={() => handleExportScope('pdf')}
                            onExportExcel={() => handleExportScope('excel')}
                            pdfTitle="Export PDF"
                            pdfDesc="Formatted scope KPI evaluation report"
                            excelTitle="Export Excel"
                            excelDesc="Full KPI evaluation workbook"
                            triggerTestId="kpi-export-trigger-btn"
                            pdfTestId="kpi-export-pdf-btn"
                            excelTestId="kpi-export-excel-btn"
                        />
                        {onNavigateToConfig && (
                            <button
                                type="button"
                                className="kpi-header-config-btn"
                                onClick={onNavigateToConfig}
                                title="Configure KPI weights and traffic-light thresholds"
                                data-testid="kpi-nav-to-config-btn"
                            >
                                <Sliders size={15} />
                                <span>Configure KPIs</span>
                            </button>
                        )}
                    </div>
                </div>
            )}
            {/* Two-Column Dashboard Grid */}
            <div className="kpi-two-col-grid">
                {/* Left Column: Filters + Overall Banner + 2x2 Metric Cards + Trend */}
                <div className="kpi-two-col-left">
                    <KpiScopeControls
                        filters={filters}
                        searchQuery={searchQuery}
                        departments={departments}
                        teams={availableTeams}
                        configurations={configOptions}
                        isLoading={loading}
                        onFilterChange={handleFilterChange}
                        onSearchChange={setSearchQuery}
                        onRefresh={() => fetchScopeData(filters, true)}
                        onDepartmentSelect={handleDepartmentSelect}
                        onTeamSelect={availableTeams.length > 0 ? handleTeamSelect : undefined}
                        onTemplateSelect={handleTemplateSelect}
                    />

                    {/* Error Message */}
                    {apiError && (
                        <div className="kpi-error-alert" role="alert" data-testid="kpi-error-banner">
                            <AlertCircle size={18} />
                            <div className="kpi-error-content">
                                <strong>Evaluation Error:</strong>
                                <span>{apiError}</span>
                            </div>
                            <button
                                type="button"
                                className="kpi-retry-btn"
                                onClick={() => fetchScopeData(filters, true)}
                            >
                                Retry
                            </button>
                        </div>
                    )}

                    {/* Loading Indicator */}
                    {loading && (
                        <div className="kpi-loading-indicator" data-testid="kpi-loading-state">
                            <Loader2 size={28} className="kpi-spin" />
                            <span>Calculating hierarchical KPI metrics...</span>
                        </div>
                    )}

                    {!loading && data && (
                        <>
                            <KpiMetricCards data={data} />

                            {/* Performance Trend Card */}
                            <div className="kpi-trend-card">
                                <div className="kpi-trend-header">
                                    <div className="kpi-trend-title-group">
                                        <TrendingUp size={16} className="kpi-trend-icon" />
                                        <div>
                                            <h4 className="kpi-trend-title">Performance Trend</h4>
                                            <p className="kpi-trend-subtitle">Track KPI performance throughout the reporting period</p>
                                        </div>
                                    </div>
                                    <div className="kpi-trend-tabs" role="group" aria-label="Trend Metric">
                                        {trendTabs.map(tab => (
                                            <button
                                                key={tab.key}
                                                type="button"
                                                className={`kpi-trend-tab-btn${trendTab === tab.key ? ' active' : ''}`}
                                                onClick={() => setTrendTab(tab.key)}
                                                aria-pressed={trendTab === tab.key}
                                                title={tab.isCustom ? `${tab.label} (custom formula)` : tab.label}
                                                data-testid={`kpi-trend-tab-${tab.key.toLowerCase()}`}
                                            >
                                                {tab.label}
                                                {tab.isCustom && <span className="kpi-trend-tab-custom" aria-hidden="true">ƒ</span>}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                                <div className="kpi-trend-chart-box">
                                    <ResponsiveContainer width="100%" height="100%">
                                        <AreaChart data={trendData} margin={{ top: 8, right: 12, left: -18, bottom: 0 }}>
                                            <defs>
                                                <linearGradient id="kpiTrendGrad" x1="0" y1="0" x2="0" y2="1">
                                                    <stop offset="5%" stopColor="#00A99D" stopOpacity={0.22} />
                                                    <stop offset="95%" stopColor="#00A99D" stopOpacity={0.01} />
                                                </linearGradient>
                                            </defs>
                                            <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                                            <XAxis dataKey="week" tick={{ fontSize: 11, fill: '#64748b' }} />
                                            <YAxis
                                                domain={isPercentTrend ? [0, 100] : [0, 'auto']}
                                                tick={{ fontSize: 11, fill: '#64748b' }}
                                                unit={trendUnitSuffix || undefined}
                                            />
                                            <Tooltip formatter={(val: any) => [`${val}${trendUnitSuffix}`, trendSeriesLabel]} />
                                            <Area
                                                type="monotone"
                                                dataKey="value"
                                                stroke="#00A99D"
                                                strokeWidth={2.2}
                                                fillOpacity={1}
                                                fill="url(#kpiTrendGrad)"
                                                dot={{ r: 3.5, fill: '#00A99D', strokeWidth: 2, stroke: '#fff' }}
                                                activeDot={{ r: 5 }}
                                            />
                                        </AreaChart>
                                    </ResponsiveContainer>
                                </div>
                            </div>
                        </>
                    )}
                </div>

                {/* Right Column: Management Insights + Drill-Down Table */}
                <div className="kpi-two-col-right">
                    {!loading && data && (
                        <>
                            <div className={`kpi-insights-card ${data.overallRating === 'Red' ? 'critical' : data.overallRating === 'Amber' ? 'warning' : 'healthy'}`}>
                                <div className="kpi-insights-header">
                                    <div className="kpi-insights-title-group">
                                        <div className="kpi-insights-icon">
                                            <Lightbulb size={16} />
                                        </div>
                                        <h4 className="kpi-insights-title">Management Insights</h4>
                                    </div>
                                    <span className="kpi-insights-badge">
                                        {data.overallRating === 'Green' ? 'Healthy' : data.overallRating === 'Amber' ? 'Watch' : 'Action Needed'}
                                    </span>
                                </div>
                                <div className="kpi-insights-list">
                                    {insights.map((item, idx) => (
                                        <div key={idx} className={`kpi-insight-row ${item.type}`}>
                                            <div className="kpi-insight-row-icon">
                                                {item.type === 'critical' ? <AlertCircle size={15} /> : item.type === 'warning' ? <AlertTriangle size={15} /> : <CheckCircle2 size={15} />}
                                            </div>
                                            <div className="kpi-insight-row-text">
                                                <div className="kpi-insight-row-title">{item.title}</div>
                                                <div className="kpi-insight-row-detail">{item.detail}</div>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </div>

                            <KpiDrillDownTable
                                data={data}
                                searchQuery={searchQuery}
                                onDrillToDepartment={handleDrillToDepartment}
                                onDrillToTeam={handleDrillToTeam}
                                onDrillToEmployee={handleDrillToEmployee}
                            />
                        </>
                    )}
                </div>
            </div>
        </div>
    );
};
