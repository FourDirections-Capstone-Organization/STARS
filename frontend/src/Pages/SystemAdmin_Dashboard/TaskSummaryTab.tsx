import React, { useMemo } from 'react';
import {
    ClipboardList,
    Loader2,
    CheckCircle2,
    AlertCircle,
    Clock,
    BarChart3,
    PieChart as PieChartIcon,
    Users,
    Calendar,
    Shield,
} from 'lucide-react';
import {
    ResponsiveContainer,
    PieChart,
    Pie,
    Cell,
    BarChart,
    Bar,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    Legend,
    LabelList,
} from 'recharts';
import StatusCard from '../../components/StatusCard/StatusCard';
import EmptyState from '../../components/ui/EmptyState';
import type { TMTask } from '../../components/TaskManager/TaskManager';
import { getDeadlineDiffDays } from '../../utils/dateUtils';

interface TaskSummaryTabProps {
    tasks: TMTask[];
}

const STATUS_COLORS: Record<string, string> = {
    'To do': '#3B82F6',
    'In progress': '#F59E0B',
    'In review': '#8B5CF6',
    'On hold': '#64748B',
    Completed: '#10B981',
    Cancelled: '#EF4444',
    Backlog: '#94A3B8',
};

const PRIORITY_COLORS: Record<string, string> = {
    Urgent: '#DC2626',
    High: '#EA580C',
    Medium: '#D97706',
    Low: '#2563EB',
};

const FLAG_COLORS = ['#00A99D', '#4318FF', '#EE5D50', '#D97706'];

export default function TaskSummaryTab({ tasks }: TaskSummaryTabProps) {
    const metrics = useMemo(() => {
        const list = tasks || [];
        let active = 0;
        let inProgress = 0;
        let inReview = 0;
        let completed = 0;
        let onHold = 0;
        let bin = 0;
        let overdue = 0;

        const statusCounts: Record<string, number> = {
            'To do': 0,
            'In progress': 0,
            'In review': 0,
            'On hold': 0,
            Completed: 0,
            Cancelled: 0,
        };

        const prioCounts: Record<string, number> = {
            Urgent: 0,
            High: 0,
            Medium: 0,
            Low: 0,
        };

        const deadlineBuckets = {
            Overdue: 0,
            'Due Today': 0,
            'Next 3 Days': 0,
            Upcoming: 0,
            'No Date': 0,
        };

        let routineCount = 0;
        let specialCount = 0;
        let confidentialCount = 0;
        let slaLockedCount = 0;

        const assigneeMap: Record<string, { name: string; active: number; completed: number; total: number }> = {};

        list.forEach((t) => {
            const rawStatus = String(t.status || 'To do');
            const isBin = t.isArchived || t.isDeleted || rawStatus === 'Cancelled';
            const isCompleted = rawStatus === 'Done' || rawStatus === 'Completed';
            const isOnHold = rawStatus === 'On hold';

            const normalizedStatus = isBin
                ? 'Cancelled'
                : isCompleted
                    ? 'Completed'
                    : rawStatus === 'Backlog'
                        ? 'To do'
                        : rawStatus;

            statusCounts[normalizedStatus] = (statusCounts[normalizedStatus] || 0) + 1;

            if (isBin) {
                bin++;
            } else if (isCompleted) {
                completed++;
            } else if (isOnHold) {
                onHold++;
            } else {
                active++;
                if (rawStatus === 'In progress') inProgress++;
                if (rawStatus === 'In review') inReview++;
            }

            if (t.priority && prioCounts[t.priority] !== undefined) {
                prioCounts[t.priority]++;
            }

            const isSpecial = String(t.classification || '').toLowerCase() === 'special';
            if (isSpecial) specialCount++;
            else routineCount++;
            if (t.isConfidential) confidentialCount++;
            if (t.isSLALocked) slaLockedCount++;

            if (!isBin && !isCompleted) {
                if (!t.dueDate) {
                    deadlineBuckets['No Date']++;
                } else {
                    const diff = getDeadlineDiffDays(t.dueDate);
                    if (diff !== null) {
                        if (diff < 0) {
                            overdue++;
                            deadlineBuckets.Overdue++;
                        } else if (diff === 0) {
                            deadlineBuckets['Due Today']++;
                        } else if (diff <= 3) {
                            deadlineBuckets['Next 3 Days']++;
                        } else {
                            deadlineBuckets.Upcoming++;
                        }
                    } else {
                        deadlineBuckets['No Date']++;
                    }
                }
            }

            if (!isBin) {
                const taskAssignees = (t.assignees && t.assignees.length > 0)
                    ? t.assignees
                    : (t.assignee ? [t.assignee] : []);
                taskAssignees.forEach((a) => {
                    const key = a.name || a.id || 'Unassigned';
                    if (!assigneeMap[key]) {
                        assigneeMap[key] = { name: key, active: 0, completed: 0, total: 0 };
                    }
                    assigneeMap[key].total++;
                    if (isCompleted) assigneeMap[key].completed++;
                    else assigneeMap[key].active++;
                });
            }
        });

        const totalNonBin = active + completed + onHold;
        const completionRate = totalNonBin > 0 ? Math.round((completed / totalNonBin) * 100) : 0;

        const statusData = Object.entries(statusCounts)
            .filter(([, value]) => value > 0)
            .map(([name, value]) => ({ name, value }));

        const priorityData = (['Urgent', 'High', 'Medium', 'Low'] as const).map((name) => ({
            name,
            count: prioCounts[name],
        }));

        const classificationData = [
            { name: 'Routine', count: routineCount },
            { name: 'Special', count: specialCount },
            { name: 'Confidential', count: confidentialCount },
            { name: 'SLA Locked', count: slaLockedCount },
        ];

        const deadlineData = Object.entries(deadlineBuckets).map(([name, count]) => ({
            name,
            count,
        }));

        const assigneeData = Object.values(assigneeMap)
            .sort((a, b) => b.total - a.total)
            .slice(0, 8)
            .map((a) => ({
                name: a.name.length > 18 ? `${a.name.slice(0, 16)}…` : a.name,
                fullName: a.name,
                Active: a.active,
                Completed: a.completed,
            }));

        return {
            total: list.length,
            active,
            inProgress,
            inReview,
            completed,
            onHold,
            bin,
            overdue,
            completionRate,
            statusData,
            priorityData,
            classificationData,
            deadlineData,
            assigneeData,
        };
    }, [tasks]);

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {/* ── Overall Status Cards ── */}
            <div className="stats-row" style={{ padding: 0 }}>
                <StatusCard
                    icon={<ClipboardList size={20} strokeWidth={2.3} />}
                    variant="teal"
                    label="TOTAL TASKS"
                    value={metrics.total}
                    subtext={`${metrics.active} active · ${metrics.onHold} on hold · ${metrics.bin} bin`}
                />
                <StatusCard
                    icon={<Loader2 size={20} strokeWidth={2.3} />}
                    variant="warning"
                    label="ACTIVE & IN PROGRESS"
                    value={metrics.active}
                    subtext={`${metrics.inProgress} in progress · ${metrics.inReview} in review`}
                />
                <StatusCard
                    icon={<CheckCircle2 size={20} strokeWidth={2.3} />}
                    variant="success"
                    label="COMPLETED"
                    value={metrics.completed}
                    subtext={`${metrics.completionRate}% overall completion rate`}
                />
                <StatusCard
                    icon={<AlertCircle size={20} strokeWidth={2.3} />}
                    variant={metrics.overdue > 0 ? 'danger' : 'teal'}
                    label="OVERDUE"
                    value={metrics.overdue}
                    subtext={metrics.overdue > 0 ? 'Active tasks past deadline' : 'All active tasks on track'}
                />
            </div>

            {/* ── Top Charts Row: Status Donut, Priority Bar, Classification & Flags ── */}
            <div className="dashboard-bottom-row" style={{ marginTop: 0 }}>
                {/* 1. Status Breakdown */}
                <div className="card" style={{ display: 'flex', flexDirection: 'column' }}>
                    <div className="card-header-layout">
                        <div className="card-header-title">
                            <PieChartIcon size={16} color="var(--teal, #00A99D)" />
                            <h3>Task Status Breakdown</h3>
                        </div>
                    </div>
                    {metrics.statusData.length === 0 ? (
                        <EmptyState message="No task data available" />
                    ) : (
                        <div style={{ position: 'relative', width: '100%', height: 245 }}>
                            <div
                                style={{
                                    position: 'absolute',
                                    top: '43%',
                                    left: '50%',
                                    transform: 'translate(-50%, -50%)',
                                    textAlign: 'center',
                                    pointerEvents: 'none',
                                }}
                            >
                                <div style={{ fontSize: 22, fontWeight: 800, color: 'var(--tp, #0F172A)', lineHeight: 1.1 }}>
                                    {metrics.completionRate}%
                                </div>
                                <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--tt, #6B7280)', marginTop: 2 }}>
                                    Completed
                                </div>
                            </div>
                            <ResponsiveContainer width="100%" height={245}>
                                <PieChart margin={{ top: 8, right: 16, bottom: 8, left: 16 }}>
                                    <Pie
                                        data={metrics.statusData}
                                        cx="50%"
                                        cy="43%"
                                        innerRadius={52}
                                        outerRadius={78}
                                        paddingAngle={3}
                                        dataKey="value"
                                    >
                                        {metrics.statusData.map((entry) => (
                                            <Cell key={entry.name} fill={STATUS_COLORS[entry.name] || '#94A3B8'} />
                                        ))}
                                    </Pie>
                                    <Tooltip contentStyle={{ borderRadius: 10, border: '1px solid var(--border)', fontSize: 12.5 }} />
                                    <Legend
                                        verticalAlign="bottom"
                                        iconType="circle"
                                        iconSize={8}
                                        formatter={(value: string) => (
                                            <span style={{ fontSize: 11.5, color: 'var(--ts, #374151)', fontWeight: 500 }}>{value}</span>
                                        )}
                                    />
                                </PieChart>
                            </ResponsiveContainer>
                        </div>
                    )}
                </div>

                {/* 2. Priority Distribution */}
                <div className="card" style={{ display: 'flex', flexDirection: 'column' }}>
                    <div className="card-header-layout">
                        <div className="card-header-title">
                            <BarChart3 size={16} color="#EA580C" />
                            <h3>Tasks by Priority</h3>
                        </div>
                    </div>
                    {metrics.total === 0 ? (
                        <EmptyState message="No task data available" />
                    ) : (
                        <ResponsiveContainer width="100%" height={245}>
                            <BarChart data={metrics.priorityData} margin={{ top: 20, right: 12, left: -14, bottom: 4 }}>
                                <CartesianGrid strokeDasharray="3 3" stroke="var(--border, #E2E8F0)" vertical={false} />
                                <XAxis dataKey="name" tick={{ fontSize: 11.5, fill: 'var(--ts, #374151)' }} axisLine={false} tickLine={false} />
                                <YAxis tick={{ fontSize: 11, fill: 'var(--tt, #6B7280)' }} axisLine={false} tickLine={false} allowDecimals={false} />
                                <Tooltip contentStyle={{ borderRadius: 10, border: '1px solid var(--border)', fontSize: 12.5 }} />
                                <Bar dataKey="count" name="Tasks" radius={[6, 6, 0, 0]} maxBarSize={42}>
                                    <LabelList dataKey="count" position="top" style={{ fontSize: 11, fontWeight: 700, fill: 'var(--tp, #0F172A)' }} />
                                    {metrics.priorityData.map((entry) => (
                                        <Cell key={entry.name} fill={PRIORITY_COLORS[entry.name] || '#64748B'} />
                                    ))}
                                </Bar>
                            </BarChart>
                        </ResponsiveContainer>
                    )}
                </div>

                {/* 3. Classification & Governance Flags */}
                <div className="card" style={{ display: 'flex', flexDirection: 'column' }}>
                    <div className="card-header-layout">
                        <div className="card-header-title">
                            <Shield size={16} color="#4318FF" />
                            <h3>Classification &amp; Flags</h3>
                        </div>
                    </div>
                    {metrics.total === 0 ? (
                        <EmptyState message="No task data available" />
                    ) : (
                        <ResponsiveContainer width="100%" height={245}>
                            <BarChart data={metrics.classificationData} margin={{ top: 20, right: 12, left: -14, bottom: 4 }}>
                                <CartesianGrid strokeDasharray="3 3" stroke="var(--border, #E2E8F0)" vertical={false} />
                                <XAxis dataKey="name" tick={{ fontSize: 11, fill: 'var(--ts, #374151)' }} axisLine={false} tickLine={false} />
                                <YAxis tick={{ fontSize: 11, fill: 'var(--tt, #6B7280)' }} axisLine={false} tickLine={false} allowDecimals={false} />
                                <Tooltip contentStyle={{ borderRadius: 10, border: '1px solid var(--border)', fontSize: 12.5 }} />
                                <Bar dataKey="count" name="Tasks" radius={[6, 6, 0, 0]} maxBarSize={42}>
                                    <LabelList dataKey="count" position="top" style={{ fontSize: 11, fontWeight: 700, fill: 'var(--tp, #0F172A)' }} />
                                    {metrics.classificationData.map((entry, idx) => (
                                        <Cell key={entry.name} fill={FLAG_COLORS[idx % FLAG_COLORS.length]} />
                                    ))}
                                </Bar>
                            </BarChart>
                        </ResponsiveContainer>
                    )}
                </div>
            </div>

            {/* ── Bottom Charts Row: Workload by Assignee & Deadline Health ── */}
            <div className="dashboard-grid">
                {/* 4. Workload by Assignee */}
                <div className="card" style={{ display: 'flex', flexDirection: 'column' }}>
                    <div className="card-header-layout">
                        <div className="card-header-title">
                            <Users size={16} color="var(--teal, #00A99D)" />
                            <h3>Workload by Assignee</h3>
                        </div>
                    </div>
                    {metrics.assigneeData.length === 0 ? (
                        <EmptyState message="No assigned tasks available" />
                    ) : (
                        <ResponsiveContainer width="100%" height={250}>
                            <BarChart data={metrics.assigneeData} layout="vertical" margin={{ top: 8, right: 24, left: 8, bottom: 4 }}>
                                <CartesianGrid strokeDasharray="3 3" stroke="var(--border, #E2E8F0)" horizontal={false} />
                                <XAxis type="number" tick={{ fontSize: 11, fill: 'var(--tt, #6B7280)' }} axisLine={false} tickLine={false} allowDecimals={false} />
                                <YAxis dataKey="name" type="category" width={116} tick={{ fontSize: 11, fill: 'var(--ts, #374151)' }} axisLine={false} tickLine={false} />
                                <Tooltip
                                    contentStyle={{ borderRadius: 10, border: '1px solid var(--border)', fontSize: 12.5 }}
                                    labelFormatter={(_, payload) => payload?.[0]?.payload?.fullName || ''}
                                />
                                <Legend verticalAlign="top" height={26} iconType="circle" iconSize={8} />
                                <Bar dataKey="Active" stackId="a" fill="#00A99D" radius={[0, 0, 0, 0]} maxBarSize={20} />
                                <Bar dataKey="Completed" stackId="a" fill="#10B981" radius={[0, 6, 6, 0]} maxBarSize={20} />
                            </BarChart>
                        </ResponsiveContainer>
                    )}
                </div>

                {/* 5. Deadline & SLA Health */}
                <div className="card" style={{ display: 'flex', flexDirection: 'column' }}>
                    <div className="card-header-layout">
                        <div className="card-header-title">
                            <Calendar size={16} color="#0284C7" />
                            <h3>Active Deadlines &amp; SLA Timeline</h3>
                        </div>
                    </div>
                    {metrics.active + metrics.onHold === 0 ? (
                        <EmptyState icon={<Clock size={20} />} message="No open deadlines" />
                    ) : (
                        <ResponsiveContainer width="100%" height={250}>
                            <BarChart data={metrics.deadlineData} margin={{ top: 20, right: 16, left: -14, bottom: 4 }}>
                                <CartesianGrid strokeDasharray="3 3" stroke="var(--border, #E2E8F0)" vertical={false} />
                                <XAxis dataKey="name" tick={{ fontSize: 11, fill: 'var(--ts, #374151)' }} axisLine={false} tickLine={false} />
                                <YAxis tick={{ fontSize: 11, fill: 'var(--tt, #6B7280)' }} axisLine={false} tickLine={false} allowDecimals={false} />
                                <Tooltip contentStyle={{ borderRadius: 10, border: '1px solid var(--border)', fontSize: 12.5 }} />
                                <Bar dataKey="count" name="Open Tasks" radius={[6, 6, 0, 0]} maxBarSize={42}>
                                    <LabelList dataKey="count" position="top" style={{ fontSize: 11, fontWeight: 700, fill: 'var(--tp, #0F172A)' }} />
                                    {metrics.deadlineData.map((entry) => {
                                        const color =
                                            entry.name === 'Overdue' ? '#DC2626'
                                            : entry.name === 'Due Today' ? '#D97706'
                                            : entry.name === 'Next 3 Days' ? '#0284C7'
                                            : entry.name === 'Upcoming' ? '#00A99D'
                                            : '#94A3B8';
                                        return <Cell key={entry.name} fill={color} />;
                                    })}
                                </Bar>
                            </BarChart>
                        </ResponsiveContainer>
                    )}
                </div>
            </div>
        </div>
    );
}
