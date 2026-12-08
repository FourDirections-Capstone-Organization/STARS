import React, { useState, useEffect } from 'react';
import {
    ChevronRight,
    Users,
    Layers,
    User,
    TrendingUp,
    Shield,
    FileText,
    FileSpreadsheet,
    CheckCircle2,
    Clock,
    AlertCircle
} from 'lucide-react';
import {
    KpiHierarchyScopeResultDTO,
    DepartmentKpiSummaryDTO,
    TeamKpiSummaryDTO,
    EmployeeKpiEvaluationResultDTO,
    TrafficLightRating
} from './types';
import { KpiScoringBadges, isUnscoredStatus } from './KpiScoringBadges';
import { getRatingBadgeClass, getRatingIcon, getComprehensiveRatingLabel } from './KpiMetricCards';
import { exportScorecard } from '../../../services/kpiService';
import Pagination from '../../../components/ui/Pagination';

interface KpiDrillDownTableProps {
    data: KpiHierarchyScopeResultDTO;
    searchQuery: string;
    onDrillToDepartment: (dept: DepartmentKpiSummaryDTO) => void;
    onDrillToTeam: (team: TeamKpiSummaryDTO) => void;
    onDrillToEmployee: (emp: EmployeeKpiEvaluationResultDTO) => void;
}

export const KpiDrillDownTable: React.FC<KpiDrillDownTableProps> = ({
    data,
    searchQuery,
    onDrillToDepartment,
    onDrillToTeam,
    onDrillToEmployee
}) => {
    const { scopeLevel } = data;
    const query = searchQuery.trim().toLowerCase();
    const [deptTab, setDeptTab] = useState<'teams' | 'employees'>('teams');

    // Pagination states (Speedex OneUI global pattern)
    const [deptPage, setDeptPage] = useState(1);
    const [deptTeamsPage, setDeptTeamsPage] = useState(1);
    const [deptEmployeesPage, setDeptEmployeesPage] = useState(1);
    const [teamMembersPage, setTeamMembersPage] = useState(1);
    const PAGE_SIZE = 8;

    useEffect(() => {
        setDeptPage(1);
        setDeptTeamsPage(1);
        setDeptEmployeesPage(1);
        setTeamMembersPage(1);
    }, [query, deptTab, data.scopeId, data.scopeLevel]);

    const renderTasksProgressCell = (completed: number, total: number, rating: TrafficLightRating) => {
        const taskPct = total > 0 ? Math.round((completed / total) * 1000) / 10 : 0;
        const barColor =
            rating === 'Green' ? '#059669' :
            rating === 'Amber' ? '#d97706' :
            '#dc2626';
        return (
            <div className="kpi-task-progress-cell">
                <span className="kpi-task-ratio">{completed} / {total}</span>
                <div className="kpi-mini-progress-track">
                    <div
                        className="kpi-mini-progress-fill"
                        style={{ width: `${Math.min(100, taskPct)}%`, background: barColor }}
                    />
                </div>
                <span className="kpi-task-pct">{taskPct.toFixed(1)}%</span>
            </div>
        );
    };

    const renderPerformanceCell = (score: number, rating: TrafficLightRating, emp?: EmployeeKpiEvaluationResultDTO) => (
        emp && isUnscoredStatus(emp.scoringStatus) ? (
            <div className="kpi-score-status-cell">
                <span className="kpi-dept-score-val">&mdash;</span>
                <KpiScoringBadges
                    scoringStatus={emp.scoringStatus}
                    scoringStatusReason={emp.scoringStatusReason}
                    showVersion={false}
                />
            </div>
        ) : (
        <div className="kpi-score-status-cell">
            <span className="kpi-dept-score-val">{score.toFixed(1)}%</span>
            <span className={`kpi-rating-badge ${getRatingBadgeClass(rating)}`}>
                {getRatingIcon(rating)}
                <span>{getComprehensiveRatingLabel(rating)}</span>
            </span>
        </div>
        )
    );

    // ──────────────────────────────────────────────
    // 1. Company Level View: Departments Table
    // ──────────────────────────────────────────────
    if (scopeLevel === 'Company') {
        const filteredDepartments = (data.departments || []).filter((dept) =>
            query ? dept.departmentName.toLowerCase().includes(query) : true
        );
        const totalDeptPages = Math.max(1, Math.ceil(filteredDepartments.length / PAGE_SIZE));
        const pagedDepartments = filteredDepartments.slice((deptPage - 1) * PAGE_SIZE, deptPage * PAGE_SIZE);

        return (
            <div className="kpi-drilldown-card" data-testid="kpi-company-view">
                <div className="kpi-table-header">
                    <div>
                        <h3 className="kpi-table-title">Departments Performance</h3>
                        <p className="kpi-table-subtitle">
                            Click any department to inspect subordinate teams and employee scorecards
                        </p>
                    </div>
                    <span className="kpi-count-pill">
                        {filteredDepartments.length} {filteredDepartments.length === 1 ? 'Department' : 'Departments'}
                    </span>
                </div>

                {filteredDepartments.length === 0 ? (
                    <div className="kpi-empty-message">No departments match your filter.</div>
                ) : (
                    <div className="kpi-table-responsive">
                        <table className="table-card-data-table kpi-table kpi-dept-table">
                            <thead>
                                <tr>
                                    <th>Department</th>
                                    <th className="text-center">Tasks</th>
                                    <th className="text-center">Performance</th>
                                    <th className="text-right">Action</th>
                                </tr>
                            </thead>
                            <tbody>
                                {pagedDepartments.map((dept) => {
                                    const taskPct = dept.totalAssignedTasks > 0
                                        ? Math.round((dept.completedTasksCount / dept.totalAssignedTasks) * 1000) / 10
                                        : 0;
                                    const barColor =
                                        dept.overallRating === 'Green' ? '#059669' :
                                        dept.overallRating === 'Amber' ? '#d97706' :
                                        '#dc2626';
                                    return (
                                        <tr
                                            key={dept.departmentId}
                                            className="kpi-clickable-row"
                                            onClick={() => onDrillToDepartment(dept)}
                                            data-testid={`dept-row-${dept.departmentId}`}
                                        >
                                            <td>
                                                <div className="kpi-dept-primary-cell">
                                                    <div className="kpi-dept-name-row">
                                                        <Layers size={13} className="kpi-dept-icon" />
                                                        <span className="kpi-dept-name-text">{dept.departmentName}</span>
                                                    </div>
                                                    <span className="kpi-dept-submeta">
                                                        {dept.totalEmployees} {dept.totalEmployees === 1 ? 'Employee' : 'Employees'} &middot; {dept.totalTeams} {dept.totalTeams === 1 ? 'Team' : 'Teams'}
                                                    </span>
                                                </div>
                                            </td>
                                            <td className="text-center">
                                                <div className="kpi-task-progress-cell">
                                                    <span className="kpi-task-ratio">
                                                        {dept.completedTasksCount} / {dept.totalAssignedTasks}
                                                    </span>
                                                    <div className="kpi-mini-progress-track">
                                                        <div
                                                            className="kpi-mini-progress-fill"
                                                            style={{ width: `${Math.min(100, taskPct)}%`, background: barColor }}
                                                        />
                                                    </div>
                                                    <span className="kpi-task-pct">{taskPct.toFixed(1)}%</span>
                                                </div>
                                            </td>
                                            <td className="text-center">
                                                <div className="kpi-score-status-cell">
                                                    <span className="kpi-dept-score-val">{dept.overallScore.toFixed(1)}%</span>
                                                    <span
                                                        className={`kpi-rating-badge ${getRatingBadgeClass(dept.overallRating)}`}
                                                    >
                                                        {getRatingIcon(dept.overallRating)}
                                                        <span>{getComprehensiveRatingLabel(dept.overallRating)}</span>
                                                    </span>
                                                </div>
                                            </td>
                                            <td className="text-right">
                                                <button
                                                    type="button"
                                                    className="kpi-drill-btn"
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        onDrillToDepartment(dept);
                                                    }}
                                                    aria-label={`Drill down into ${dept.departmentName}`}
                                                >
                                                    <span>Details</span>
                                                    <ChevronRight size={13} />
                                                </button>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                        {filteredDepartments.length > 0 && (
                            <div className="table-card-pagination-bar">
                                <span className="table-card-pagination-info">
                                    Showing {Math.min((deptPage - 1) * PAGE_SIZE + 1, filteredDepartments.length)}–{Math.min(deptPage * PAGE_SIZE, filteredDepartments.length)} of {filteredDepartments.length} departments
                                </span>
                                <Pagination
                                    currentPage={deptPage}
                                    totalPages={totalDeptPages}
                                    onPageChange={setDeptPage}
                                />
                            </div>
                        )}
                    </div>
                )}
            </div>
        );
    }

    // ──────────────────────────────────────────────
    // 2. Department Level View: Teams & Employees
    // ──────────────────────────────────────────────
    if (scopeLevel === 'Department') {
        const filteredTeams = (data.teams || []).filter((team) =>
            query
                ? team.teamName.toLowerCase().includes(query) ||
                  (team.teamLeaderName && team.teamLeaderName.toLowerCase().includes(query))
                : true
        );
        const totalTeamsPages = Math.max(1, Math.ceil(filteredTeams.length / PAGE_SIZE));
        const pagedTeams = filteredTeams.slice((deptTeamsPage - 1) * PAGE_SIZE, deptTeamsPage * PAGE_SIZE);

        const filteredEmployees = (data.employees || []).filter((emp) =>
            query
                ? emp.employeeName.toLowerCase().includes(query) ||
                  emp.employeeNumber.toLowerCase().includes(query) ||
                  (emp.role && emp.role.toLowerCase().includes(query))
                : true
        );
        const totalDeptEmpPages = Math.max(1, Math.ceil(filteredEmployees.length / PAGE_SIZE));
        const pagedDeptEmployees = filteredEmployees.slice((deptEmployeesPage - 1) * PAGE_SIZE, deptEmployeesPage * PAGE_SIZE);

        return (
            <div className="kpi-drilldown-card" data-testid="kpi-department-view">
                <div className="kpi-table-tabs">
                    <button
                        type="button"
                        className={`kpi-tab-btn ${deptTab === 'teams' ? 'active' : ''}`}
                        onClick={() => setDeptTab('teams')}
                        data-testid="tab-teams"
                    >
                        <Users size={16} />
                        <span>Teams in Department ({filteredTeams.length})</span>
                    </button>
                    <button
                        type="button"
                        className={`kpi-tab-btn ${deptTab === 'employees' ? 'active' : ''}`}
                        onClick={() => setDeptTab('employees')}
                        data-testid="tab-employees"
                    >
                        <User size={16} />
                        <span>All Employees ({filteredEmployees.length})</span>
                    </button>
                </div>

                {deptTab === 'teams' ? (
                    filteredTeams.length === 0 ? (
                        <div className="kpi-empty-message">No teams found in this department.</div>
                    ) : (
                        <div className="kpi-table-responsive">
                            <table className="table-card-data-table kpi-table">
                                <thead>
                                    <tr>
                                        <th>Team</th>
                                        <th className="text-center">Tasks</th>
                                        <th className="text-center">Performance</th>
                                        <th className="text-right">Action</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {pagedTeams.map((team) => (
                                        <tr
                                            key={team.teamId}
                                            className="kpi-clickable-row"
                                            onClick={() => onDrillToTeam(team)}
                                            data-testid={`team-row-${team.teamId}`}
                                        >
                                            <td>
                                                <div className="kpi-dept-primary-cell">
                                                    <div className="kpi-dept-name-row">
                                                        <Users size={13} className="kpi-dept-icon" />
                                                        <span className="kpi-dept-name-text">{team.teamName}</span>
                                                    </div>
                                                    <span className="kpi-dept-submeta">
                                                        {team.teamLeaderName || 'Unassigned'} &middot; {team.memberCount} {team.memberCount === 1 ? 'Member' : 'Members'}
                                                    </span>
                                                </div>
                                            </td>
                                            <td className="text-center">
                                                {renderTasksProgressCell(team.completedTasksCount, team.totalAssignedTasks, team.overallRating)}
                                            </td>
                                            <td className="text-center">
                                                {renderPerformanceCell(team.overallScore, team.overallRating)}
                                            </td>
                                            <td className="text-right">
                                                <button
                                                    type="button"
                                                    className="kpi-drill-btn"
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        onDrillToTeam(team);
                                                    }}
                                                    aria-label={`Drill down into ${team.teamName}`}
                                                >
                                                    <span>Details</span>
                                                    <ChevronRight size={13} />
                                                </button>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                            {filteredTeams.length > 0 && (
                                <div className="table-card-pagination-bar">
                                    <span className="table-card-pagination-info">
                                        Showing {Math.min((deptTeamsPage - 1) * PAGE_SIZE + 1, filteredTeams.length)}–{Math.min(deptTeamsPage * PAGE_SIZE, filteredTeams.length)} of {filteredTeams.length} teams
                                    </span>
                                    <Pagination
                                        currentPage={deptTeamsPage}
                                        totalPages={totalTeamsPages}
                                        onPageChange={setDeptTeamsPage}
                                    />
                                </div>
                            )}
                        </div>
                    )
                ) : filteredEmployees.length === 0 ? (
                    <div className="kpi-empty-message">No employees match this filter.</div>
                ) : (
                    <div className="kpi-table-responsive">
                        <table className="table-card-data-table kpi-table">
                            <thead>
                                <tr>
                                    <th>Employee</th>
                                    <th className="text-center">Tasks</th>
                                    <th className="text-center">Performance</th>
                                    <th className="text-right">Action</th>
                                </tr>
                            </thead>
                            <tbody>
                                {pagedDeptEmployees.map((emp) => (
                                    <tr
                                        key={emp.employeeId}
                                        className="kpi-clickable-row"
                                        onClick={() => onDrillToEmployee(emp)}
                                        data-testid={`employee-row-${emp.employeeId}`}
                                    >
                                        <td>
                                            <div className="kpi-dept-primary-cell">
                                                <div className="kpi-dept-name-row">
                                                    <User size={13} className="kpi-dept-icon" />
                                                    <span className="kpi-dept-name-text">{emp.employeeName}</span>
                                                </div>
                                                <div className="kpi-emp-role-row">
                                                    {emp.role && <span className="kpi-role-badge">{emp.role}</span>}
                                                    <KpiScoringBadges configurationVersion={emp.configurationVersion} />
                                                    <span className="kpi-dept-submeta kpi-dept-submeta--inline">
                                                        #{emp.employeeNumber}{emp.jobPositionTitle ? ` · ${emp.jobPositionTitle}` : ''}
                                                    </span>
                                                </div>
                                            </div>
                                        </td>
                                        <td className="text-center">
                                            {renderTasksProgressCell(emp.completedTasksCount, emp.totalAssignedTasks, emp.overallRating)}
                                        </td>
                                        <td className="text-center">
                                            {renderPerformanceCell(emp.overallScore, emp.overallRating, emp)}
                                        </td>
                                        <td className="text-right">
                                            <button
                                                type="button"
                                                className="kpi-drill-btn"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    onDrillToEmployee(emp);
                                                }}
                                                aria-label={`View scorecard for ${emp.employeeName}`}
                                            >
                                                <span>Details</span>
                                                <ChevronRight size={13} />
                                            </button>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                        {filteredEmployees.length > 0 && (
                            <div className="table-card-pagination-bar">
                                <span className="table-card-pagination-info">
                                    Showing {Math.min((deptEmployeesPage - 1) * PAGE_SIZE + 1, filteredEmployees.length)}–{Math.min(deptEmployeesPage * PAGE_SIZE, filteredEmployees.length)} of {filteredEmployees.length} employees
                                </span>
                                <Pagination
                                    currentPage={deptEmployeesPage}
                                    totalPages={totalDeptEmpPages}
                                    onPageChange={setDeptEmployeesPage}
                                />
                            </div>
                        )}
                    </div>
                )}
            </div>
        );
    }

    // ──────────────────────────────────────────────
    // 3. Team Level View: Team Members Table
    // ──────────────────────────────────────────────
    if (scopeLevel === 'Team') {
        const filteredEmployees = (data.employees || []).filter((emp) =>
            query
                ? emp.employeeName.toLowerCase().includes(query) ||
                  emp.employeeNumber.toLowerCase().includes(query) ||
                  (emp.role && emp.role.toLowerCase().includes(query))
                : true
        );
        const totalTeamMemberPages = Math.max(1, Math.ceil(filteredEmployees.length / PAGE_SIZE));
        const pagedTeamMembers = filteredEmployees.slice((teamMembersPage - 1) * PAGE_SIZE, teamMembersPage * PAGE_SIZE);

        return (
            <div className="kpi-drilldown-card" data-testid="kpi-team-view">
                <div className="kpi-table-header">
                    <div>
                        <h3 className="kpi-table-title">Team Members</h3>
                        <p className="kpi-table-subtitle">
                            Individual performance evaluations for members of {data.scopeName}
                        </p>
                    </div>
                    <span className="kpi-count-pill">
                        {filteredEmployees.length} {filteredEmployees.length === 1 ? 'Member' : 'Members'}
                    </span>
                </div>

                {filteredEmployees.length === 0 ? (
                    <div className="kpi-empty-message">No members found matching your filter.</div>
                ) : (
                    <div className="kpi-table-responsive">
                        <table className="table-card-data-table kpi-table">
                            <thead>
                                <tr>
                                    <th>Member</th>
                                    <th className="text-center">Tasks</th>
                                    <th className="text-center">Performance</th>
                                    <th className="text-right">Action</th>
                                </tr>
                            </thead>
                            <tbody>
                                {pagedTeamMembers.map((emp) => (
                                    <tr
                                        key={emp.employeeId}
                                        className="kpi-clickable-row"
                                        onClick={() => onDrillToEmployee(emp)}
                                        data-testid={`team-member-row-${emp.employeeId}`}
                                    >
                                        <td>
                                            <div className="kpi-dept-primary-cell">
                                                <div className="kpi-dept-name-row">
                                                    <User size={13} className="kpi-dept-icon" />
                                                    <span className="kpi-dept-name-text">{emp.employeeName}</span>
                                                </div>
                                                <div className="kpi-emp-role-row">
                                                    {emp.role && <span className="kpi-role-badge">{emp.role}</span>}
                                                    <KpiScoringBadges configurationVersion={emp.configurationVersion} />
                                                    <span className="kpi-dept-submeta kpi-dept-submeta--inline">
                                                        #{emp.employeeNumber}{emp.jobPositionTitle ? ` · ${emp.jobPositionTitle}` : ''}
                                                    </span>
                                                </div>
                                            </div>
                                        </td>
                                        <td className="text-center">
                                            {renderTasksProgressCell(emp.completedTasksCount, emp.totalAssignedTasks, emp.overallRating)}
                                        </td>
                                        <td className="text-center">
                                            {renderPerformanceCell(emp.overallScore, emp.overallRating, emp)}
                                        </td>
                                        <td className="text-right">
                                            <button
                                                type="button"
                                                className="kpi-drill-btn"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    onDrillToEmployee(emp);
                                                }}
                                                aria-label={`View scorecard for ${emp.employeeName}`}
                                            >
                                                <span>Details</span>
                                                <ChevronRight size={13} />
                                            </button>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                        {filteredEmployees.length > 0 && (
                            <div className="table-card-pagination-bar">
                                <span className="table-card-pagination-info">
                                    Showing {Math.min((teamMembersPage - 1) * PAGE_SIZE + 1, filteredEmployees.length)}–{Math.min(teamMembersPage * PAGE_SIZE, filteredEmployees.length)} of {filteredEmployees.length} members
                                </span>
                                <Pagination
                                    currentPage={teamMembersPage}
                                    totalPages={totalTeamMemberPages}
                                    onPageChange={setTeamMembersPage}
                                />
                            </div>
                        )}
                    </div>
                )}
            </div>
        );
    }

    // ──────────────────────────────────────────────
    // 4. Employee Level View: Detailed Individual Scorecard
    // ──────────────────────────────────────────────
    const emp = data.employees && data.employees.length > 0 ? data.employees[0] : null;

    return (
        <div className="kpi-drilldown-card" data-testid="kpi-employee-view">
            <div className="kpi-employee-scorecard-header">
                <div>
                    <h3 className="kpi-table-title">Employee Performance Scorecard</h3>
                    <p className="kpi-table-subtitle">
                        Comprehensive metric breakdown and weighted contribution evaluation
                    </p>
                </div>
                {emp && (
                    <div className="kpi-employee-meta-tags">
                        <div className="kpi-emp-export-btns">
                            <button
                                type="button"
                                className="kpi-export-btn kpi-export-pdf-btn"
                                onClick={() => exportScorecard(emp.employeeId, 'pdf', data.periodStart, data.periodEnd, data.configurationId)}
                                data-testid="emp-export-pdf-btn"
                                title="Export employee scorecard to PDF"
                            >
                                <FileText size={14} />
                                <span>Export PDF</span>
                            </button>
                            <button
                                type="button"
                                className="kpi-export-btn kpi-export-excel-btn"
                                onClick={() => exportScorecard(emp.employeeId, 'excel', data.periodStart, data.periodEnd, data.configurationId)}
                                data-testid="emp-export-excel-btn"
                                title="Export employee scorecard to Excel"
                            >
                                <FileSpreadsheet size={14} />
                                <span>Export Excel</span>
                            </button>
                        </div>
                        <span className="kpi-emp-number-badge">ID: #{emp.employeeNumber}</span>
                        {emp.role && <span className="kpi-role-badge">{emp.role}</span>}
                        {emp.jobPositionTitle && (
                            <span className="kpi-pos-badge">{emp.jobPositionTitle}</span>
                        )}
                    </div>
                )}
            </div>

            {/* Metrics Breakdown Table */}
            <div className="kpi-table-responsive">
                <table className="table-card-data-table kpi-table">
                    <thead>
                        <tr>
                            <th>Metric Name</th>
                            <th className="text-center">Weight</th>
                            <th className="text-center">Target</th>
                            <th className="text-center">Actual Value</th>
                            <th className="text-center">Weighted Score</th>
                            <th className="text-center">Status</th>
                        </tr>
                    </thead>
                    <tbody>
                        {(data.metrics || []).map((metric) => (
                            <tr key={metric.metricCode} data-testid={`emp-metric-row-${metric.metricCode.toLowerCase()}`}>
                                <td className="font-semibold">
                                    <div>
                                        <span>{metric.name}</span>
                                        {metric.isCustomFormula && metric.customFormula && (
                                            <div className="kpi-formula-preview">
                                                <code>Formula: {metric.customFormula}</code>
                                            </div>
                                        )}
                                    </div>
                                </td>
                                <td className="text-center">{metric.weight}%</td>
                                <td className="text-center">
                                    {metric.targetValue}
                                    {metric.unit}
                                </td>
                                <td className="text-center font-bold">
                                    {metric.actualValue.toFixed(1)}
                                    {metric.unit}
                                </td>
                                <td className="text-center font-bold">
                                    {metric.weightedScore.toFixed(1)} pts
                                </td>
                                <td className="text-center">
                                    <span
                                        className={`kpi-rating-badge ${getRatingBadgeClass(metric.rating)}`}
                                    >
                                        {getRatingIcon(metric.rating)}
                                        <span>{getComprehensiveRatingLabel(metric.rating)}</span>
                                    </span>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>

            {/* Task Performance Snapshot */}
            <div className="kpi-task-breakdown-panel">
                <h4 className="kpi-panel-title">Task Quality &amp; Volume Metrics</h4>
                <div className="kpi-task-stats-grid">
                    <div className="kpi-task-stat-item">
                        <span className="kpi-stat-label">Assigned Tasks</span>
                        <span className="kpi-stat-val">{data.totalAssignedTasks}</span>
                    </div>
                    <div className="kpi-task-stat-item">
                        <span className="kpi-stat-label">Completed Tasks</span>
                        <span className="kpi-stat-val text-success">{data.completedTasksCount}</span>
                    </div>
                    <div className="kpi-task-stat-item">
                        <span className="kpi-stat-label">On-Time Deliveries</span>
                        <span className="kpi-stat-val">{data.onTimeTasksCount}</span>
                    </div>
                    <div className="kpi-task-stat-item">
                        <span className="kpi-stat-label">In-Full Deliveries</span>
                        <span className="kpi-stat-val">{data.inFullTasksCount}</span>
                    </div>
                    <div className="kpi-task-stat-item">
                        <span className="kpi-stat-label">OTIF Tasks</span>
                        <span className="kpi-stat-val">{data.otifTasksCount}</span>
                    </div>
                    <div className="kpi-task-stat-item">
                        <span className="kpi-stat-label">Pushbacks / Reworks</span>
                        <span className="kpi-stat-val text-warning">{data.reworkTasksCount}</span>
                    </div>
                    <div className="kpi-task-stat-item">
                        <span className="kpi-stat-label">Total Handling Hours</span>
                        <span className="kpi-stat-val">{(data.totalHandlingHours ?? 0).toFixed(1)} hrs</span>
                    </div>
                </div>
            </div>
        </div>
    );
};
