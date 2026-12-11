import React, { useMemo } from 'react';
import { filterHierarchyDepartments } from '../../../components/SystemAccessConfigCard/SystemAccessConfigCard';
import {
    Calendar,
    Filter,
    Search,
    RotateCcw,
    Layers,
    Users,
    Shield,
    Sliders
} from 'lucide-react';
import {
    ScopeFilterState,
    TimeframePreset,
    DepartmentOption,
    TeamOption,
    KpiConfigurationOption
} from './types';
import DateRangePicker from '../../../components/ui/DateRangePicker';

/** The five canonical KPI target roles (FR-058), aligned with `KPI_ROLES` in KPI Configuration. */
export const KPI_REPORT_ROLES = ['Manager', 'Coordinator', 'Dispatcher', 'Encoder', 'Courier'] as const;

const sameRole = (a?: string, b?: string) =>
    (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();

/**
 * A template is compatible with a role filter when either side is unscoped
 * ("All Roles" filter, or a template without a TargetRole) or both name the same role.
 */
export const isTemplateCompatibleWithRole = (template: KpiConfigurationOption, role?: string) =>
    !role || !template.targetRole || sameRole(template.targetRole, role);

export const templateHasCustomFormula = (template: KpiConfigurationOption) =>
    (template.metrics ?? []).some((m) => m.isCustomFormula && Boolean(m.customFormula));

export const formatTemplateLabel = (template: KpiConfigurationOption) => {
    const parts = [template.title];
    if (template.targetRole) parts.push(template.targetRole);
    if (template.departmentName) parts.push(template.departmentName);
    if (template.versionNumber) parts.push(`v${template.versionNumber}`);
    if (templateHasCustomFormula(template)) parts.push('ƒ Custom');
    return parts.join(' · ');
};

interface KpiScopeControlsProps {
    filters: ScopeFilterState;
    searchQuery: string;
    departments?: DepartmentOption[];
    teams?: TeamOption[];
    configurations?: KpiConfigurationOption[];
    isLoading: boolean;
    onFilterChange: (newFilters: Partial<ScopeFilterState>) => void;
    onSearchChange: (query: string) => void;
    onRefresh: () => void;
    onDepartmentSelect?: (deptId: string) => void;
    onTeamSelect?: (teamId: string) => void;
    /** Applies a template selection (incl. role/department alignment). Falls back to onFilterChange. */
    onTemplateSelect?: (configurationId?: string) => void;
}

export const KpiScopeControls: React.FC<KpiScopeControlsProps> = ({
    filters,
    searchQuery,
    departments = [],
    teams = [],
    configurations = [],
    isLoading,
    onFilterChange,
    onSearchChange,
    onRefresh,
    onDepartmentSelect,
    onTeamSelect,
    onTemplateSelect
}) => {
    const selectedTemplate = configurations.find((c) => c.id === filters.configurationId);
    const matchingTemplates = configurations.filter((c) => isTemplateCompatibleWithRole(c, filters.role));
    const otherTemplates = configurations.filter((c) => !isTemplateCompatibleWithRole(c, filters.role));

    // Changing the role clears a selected template scoped to a different role, so the
    // backend never silently drops it (FR-058 strict role isolation).
    const handleRoleChange = (role: string) => {
        const conflicts = selectedTemplate !== undefined && !isTemplateCompatibleWithRole(selectedTemplate, role);
        onFilterChange(conflicts ? { role, configurationId: undefined } : { role });
    };

    // Selecting a role-scoped template aligns the role filter to its TargetRole.
    const handleTemplateChange = (value: string) => {
        const configurationId = value || undefined;
        if (onTemplateSelect) {
            onTemplateSelect(configurationId);
            return;
        }
        const template = configurations.find((c) => c.id === configurationId);
        onFilterChange(
            template?.targetRole
                ? { configurationId, role: template.targetRole }
                : { configurationId }
        );
    };

    const handleTimeframeChange = (preset: TimeframePreset) => {
        const today = new Date();
        const formatDate = (d: Date) => d.toISOString().split('T')[0];

        let start = new Date(today);
        let end = new Date(today);

        switch (preset) {
            case '7d':
                start.setDate(today.getDate() - 7);
                break;
            case '30d':
                start.setDate(today.getDate() - 30);
                break;
            case 'month':
                start = new Date(today.getFullYear(), today.getMonth(), 1);
                break;
            case 'quarter':
                start.setDate(today.getDate() - 90);
                break;
            case 'custom':
                // retain existing dates
                onFilterChange({ timeframe: 'custom' });
                return;
        }

        onFilterChange({
            timeframe: preset,
            startDate: formatDate(start),
            endDate: formatDate(end)
        });
    };

    const visibleDepartments = useMemo(() => filterHierarchyDepartments(departments), [departments]);

    return (
        <div className="kpi-controls-card">
            <div className="kpi-controls-top-row">
                <div className="kpi-controls-period-group">
                    {/* Timeframe Presets */}
                    <div className="kpi-timeframe-presets" role="group" aria-label="Timeframe presets">
                        <span className="kpi-filter-label">
                            <Calendar size={15} />
                            <span>Period:</span>
                        </span>
                        <button
                            type="button"
                            className={`kpi-preset-btn ${filters.timeframe === '7d' ? 'active' : ''}`}
                            onClick={() => handleTimeframeChange('7d')}
                        >
                            Last 7 Days
                        </button>
                        <button
                            type="button"
                            className={`kpi-preset-btn ${filters.timeframe === '30d' ? 'active' : ''}`}
                            onClick={() => handleTimeframeChange('30d')}
                        >
                            Last 30 Days
                        </button>
                        <button
                            type="button"
                            className={`kpi-preset-btn ${filters.timeframe === 'month' ? 'active' : ''}`}
                            onClick={() => handleTimeframeChange('month')}
                        >
                            This Month
                        </button>
                        <button
                            type="button"
                            className={`kpi-preset-btn ${filters.timeframe === 'custom' ? 'active' : ''}`}
                            onClick={() => handleTimeframeChange('custom')}
                        >
                            Custom Range
                        </button>
                    </div>

                    {/* Date Range Picker */}
                    <div className="kpi-date-inputs">
                        <DateRangePicker
                            startDate={filters.startDate}
                            endDate={filters.endDate}
                            onChange={(start, end) =>
                                onFilterChange({
                                    startDate: start,
                                    endDate: end,
                                    timeframe: 'custom'
                                })
                            }
                            onClear={() => handleTimeframeChange('30d')}
                            placeholder="Select date range…"
                            ariaLabel="KPI evaluation date range"
                        />
                    </div>
                </div>

                {/* Refresh Button */}
                <button
                    type="button"
                    className="kpi-refresh-btn"
                    onClick={onRefresh}
                    disabled={isLoading}
                    title="Refresh evaluations"
                    aria-label="Refresh evaluations"
                >
                    <RotateCcw size={16} className={isLoading ? 'kpi-spin' : ''} />
                    <span>{isLoading ? 'Calculating...' : 'Evaluate'}</span>
                </button>
            </div>

            <div className="kpi-controls-bottom-row">
                {/* Role Filter */}
                <div className="kpi-filter-item">
                    <label htmlFor="kpi-role-filter">
                        <Shield size={14} />
                        <span>Role:</span>
                    </label>
                    <select
                        id="kpi-role-filter"
                        value={filters.role}
                        onChange={(e) => handleRoleChange(e.target.value)}
                        aria-label="Filter by role"
                    >
                        <option value="">All Roles</option>
                        {KPI_REPORT_ROLES.map((role) => (
                            <option key={role} value={role}>
                                {role}
                            </option>
                        ))}
                    </select>
                </div>

                {/* Department Dropdown (Scope Jump) */}
                {visibleDepartments.length > 0 && onDepartmentSelect && (
                    <div className="kpi-filter-item">
                        <label htmlFor="kpi-dept-filter">
                            <Layers size={14} />
                            <span>Department:</span>
                        </label>
                        <select
                            id="kpi-dept-filter"
                            value={filters.departmentId || ''}
                            onChange={(e) => onDepartmentSelect(e.target.value)}
                            aria-label="Filter by department"
                        >
                            <option value="">All Departments (Company)</option>
                            {visibleDepartments.map((dept) => (
                                <option key={dept.id} value={dept.id}>
                                    {dept.name}
                                </option>
                            ))}
                        </select>
                    </div>
                )}

                {/* Team Dropdown (Scope Jump) */}
                {teams.length > 0 && onTeamSelect && (
                    <div className="kpi-filter-item">
                        <label htmlFor="kpi-team-filter">
                            <Users size={14} />
                            <span>Team:</span>
                        </label>
                        <select
                            id="kpi-team-filter"
                            value={filters.teamId || ''}
                            onChange={(e) => onTeamSelect(e.target.value)}
                            aria-label="Filter by team"
                        >
                            <option value="">All Teams</option>
                            {teams.map((t) => (
                                <option key={t.id} value={t.id}>
                                    {t.name}
                                </option>
                            ))}
                        </select>
                    </div>
                )}

                {/* KPI Evaluation Template Dropdown */}
                {configurations.length > 0 && (
                    <div className="kpi-filter-item">
                        <div className="kpi-filter-label-row">
                            <label htmlFor="kpi-template-filter">
                                <Sliders size={14} />
                                <span>Template:</span>
                            </label>
                            {selectedTemplate && (
                                <span
                                    className="kpi-template-active-chip"
                                    data-testid="kpi-template-active-chip"
                                    title={`Applied KPI template: ${formatTemplateLabel(selectedTemplate)}`}
                                >
                                    Applied{selectedTemplate.versionNumber ? ` v${selectedTemplate.versionNumber}` : ''}
                                    {selectedTemplate.targetRole ? ` · ${selectedTemplate.targetRole}` : ''}
                                    {templateHasCustomFormula(selectedTemplate) && (
                                        <span className="kpi-custom-formula-badge">Custom</span>
                                    )}
                                </span>
                            )}
                        </div>
                        <select
                            id="kpi-template-filter"
                            value={filters.configurationId || ''}
                            onChange={(e) => handleTemplateChange(e.target.value)}
                            aria-label="Filter by KPI evaluation template"
                            data-testid="kpi-template-select"
                        >
                            <option value="">Default (Auto-Resolve)</option>
                            {filters.role && otherTemplates.length > 0 ? (
                                <>
                                    {matchingTemplates.length > 0 && (
                                        <optgroup label={`Matching ${filters.role}`}>
                                            {matchingTemplates.map((cfg) => (
                                                <option key={cfg.id} value={cfg.id}>
                                                    {formatTemplateLabel(cfg)}
                                                </option>
                                            ))}
                                        </optgroup>
                                    )}
                                    <optgroup label="Other Roles (switches role filter)">
                                        {otherTemplates.map((cfg) => (
                                            <option key={cfg.id} value={cfg.id}>
                                                {formatTemplateLabel(cfg)}
                                            </option>
                                        ))}
                                    </optgroup>
                                </>
                            ) : (
                                configurations.map((cfg) => (
                                    <option key={cfg.id} value={cfg.id}>
                                        {formatTemplateLabel(cfg)}
                                    </option>
                                ))
                            )}
                        </select>
                    </div>
                )}

                {/* Search in View */}
                <div className="kpi-filter-item">
                    <label htmlFor="kpi-search-input">
                        <Search size={14} />
                        <span>Search:</span>
                    </label>
                    <div className="kpi-search-box">
                        <Search size={15} className="kpi-search-icon" />
                        <input
                            id="kpi-search-input"
                            type="text"
                            placeholder="Search departments, teams, or employees..."
                            value={searchQuery}
                            onChange={(e) => onSearchChange(e.target.value)}
                            aria-label="Search items"
                        />
                        {searchQuery && (
                            <button
                                type="button"
                                className="kpi-clear-search-btn"
                                onClick={() => onSearchChange('')}
                                aria-label="Clear search"
                            >
                                &times;
                            </button>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
};
