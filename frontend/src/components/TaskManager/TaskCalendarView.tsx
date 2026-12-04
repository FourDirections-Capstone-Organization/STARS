import React, { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Calendar as CalendarIcon, ArrowRight, Zap } from 'lucide-react';
import type { TMTask } from './TaskManager';
import { getDeadlineDiffDays } from '../../utils/dateUtils';
import Pagination from '../ui/Pagination';

interface TaskCalendarViewProps {
    tasks: TMTask[];
    onView: (id: string) => void;
    onViewAllTable: () => void;
}

type CalMode = 'month' | 'week' | 'day';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const PRIO_COLORS: Record<string, { bg: string; color: string }> = {
    Urgent: { bg: '#fef2f2', color: '#dc2626' },
    High: { bg: '#fff7ed', color: '#ea580c' },
    Medium: { bg: '#eff6ff', color: '#2563eb' },
    Low: { bg: '#f5f3ff', color: '#7c3aed' },
};

const toDateKey = (d: Date): string => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
};

const parseTaskDate = (raw?: string): Date | null => {
    if (!raw) return null;
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return null;
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
};

const getStatusStyle = (t: TMTask): { dot: string; bg: string; border: string; text: string; key: string } => {
    const s = String(t.status || '');
    const isCompleted = s === 'Done' || s === 'Completed';
    if (isCompleted) return { dot: '#059669', bg: '#d1fae5', border: '#6ee7b7', text: '#064e3b', key: 'completed' };
    const diff = t.dueDate ? getDeadlineDiffDays(t.dueDate) : null;
    if (diff !== null && diff < 0) return { dot: '#dc2626', bg: '#fee2e2', border: '#fca5a5', text: '#7f1d1d', key: 'overdue' };
    if (s === 'In review') return { dot: '#6d28d9', bg: '#ede9fe', border: '#c4b5fd', text: '#4c1d95', key: 'review' };
    if (s === 'In progress') return { dot: '#b45309', bg: '#fef08a', border: '#eab308', text: '#713f12', key: 'inprogress' };
    return { dot: '#2563eb', bg: '#dbeafe', border: '#93c5fd', text: '#1e3a8a', key: 'todo' };
};

export default function TaskCalendarView({ tasks, onView, onViewAllTable }: TaskCalendarViewProps) {
    const today = useMemo(() => {
        const now = new Date();
        return new Date(now.getFullYear(), now.getMonth(), now.getDate());
    }, []);
    const todayKey = toDateKey(today);

    const [calMode, setCalMode] = useState<CalMode>('month');
    const [cursorDate, setCursorDate] = useState<Date>(() => new Date(today.getFullYear(), today.getMonth(), today.getDate()));
    const [selectedDayKey, setSelectedDayKey] = useState<string>(todayKey);
    const [dayPage, setDayPage] = useState<number>(1);
    const DAY_PAGE_SIZE = 6;

    useEffect(() => {
        setDayPage(1);
    }, [selectedDayKey]);

    const tasksByDate = useMemo(() => {
        const map: Record<string, TMTask[]> = {};
        tasks.forEach((t) => {
            const parsed = parseTaskDate(t.dueDate);
            if (!parsed) return;
            const k = toDateKey(parsed);
            if (!map[k]) map[k] = [];
            map[k].push(t);
        });
        return map;
    }, [tasks]);

    const upcomingTasks = useMemo(() => {
        return [...tasks]
            .filter((t) => t.status !== 'Done' && t.status !== 'Completed' && t.status !== 'Cancelled' && t.dueDate)
            .sort((a, b) => new Date(a.dueDate!).getTime() - new Date(b.dueDate!).getTime())
            .slice(0, 6);
    }, [tasks]);

    const monthGridDays = useMemo(() => {
        const year = cursorDate.getFullYear();
        const month = cursorDate.getMonth();
        const firstOfMonth = new Date(year, month, 1);
        const startOffset = firstOfMonth.getDay();
        const startDate = new Date(year, month, 1 - startOffset);
        const days: Date[] = [];
        for (let i = 0; i < 35; i++) {
            days.push(new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate() + i));
        }
        // If month spans into 6th week, add 7 more days
        const lastShown = days[days.length - 1];
        const lastOfMonth = new Date(year, month + 1, 0);
        if (lastShown < lastOfMonth) {
            for (let i = 1; i <= 7; i++) {
                days.push(new Date(lastShown.getFullYear(), lastShown.getMonth(), lastShown.getDate() + i));
            }
        }
        return days;
    }, [cursorDate]);

    const weekGridDays = useMemo(() => {
        const start = new Date(cursorDate.getFullYear(), cursorDate.getMonth(), cursorDate.getDate() - cursorDate.getDay());
        return Array.from({ length: 7 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
    }, [cursorDate]);

    const handleStep = (dir: -1 | 1) => {
        setCursorDate((prev) => {
            if (calMode === 'month') return new Date(prev.getFullYear(), prev.getMonth() + dir, 1);
            if (calMode === 'week') return new Date(prev.getFullYear(), prev.getMonth(), prev.getDate() + dir * 7);
            const next = new Date(prev.getFullYear(), prev.getMonth(), prev.getDate() + dir);
            setSelectedDayKey(toDateKey(next));
            return next;
        });
    };

    const headerLabel = useMemo(() => {
        if (calMode === 'month') {
            return cursorDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
        }
        if (calMode === 'week') {
            const s = weekGridDays[0];
            const e = weekGridDays[6];
            return `${s.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} – ${e.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`;
        }
        return cursorDate.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
    }, [calMode, cursorDate, weekGridDays]);

    const dayViewTasks = tasksByDate[selectedDayKey] || [];
    const dayTotalPages = Math.max(1, Math.ceil(dayViewTasks.length / DAY_PAGE_SIZE));
    const safeDayPage = Math.min(dayPage, dayTotalPages);
    const pagedDayTasks = dayViewTasks.slice((safeDayPage - 1) * DAY_PAGE_SIZE, safeDayPage * DAY_PAGE_SIZE);

    return (
        <div className="tm-cal-root">
            {/* ── Top Calendar Controls ── */}
            <div className="tm-cal-topbar">
                <div className="tm-cal-nav-group">
                    <button type="button" className="tm-cal-nav-btn" onClick={() => handleStep(-1)} aria-label="Previous">
                        <ChevronLeft size={15} />
                    </button>
                    <span className="tm-cal-period-label">{headerLabel}</span>
                    <button type="button" className="tm-cal-nav-btn" onClick={() => handleStep(1)} aria-label="Next">
                        <ChevronRight size={15} />
                    </button>
                    <button
                        type="button"
                        className="tm-cal-today-btn"
                        onClick={() => {
                            setCursorDate(today);
                            setSelectedDayKey(todayKey);
                        }}
                    >
                        Today
                    </button>
                </div>

                <div className="tm-cal-mode-group">
                    {(['month', 'week', 'day'] as CalMode[]).map((m) => (
                        <button
                            key={m}
                            type="button"
                            className={`tm-cal-mode-btn${calMode === m ? ' active' : ''}`}
                            onClick={() => setCalMode(m)}
                        >
                            {m.charAt(0).toUpperCase() + m.slice(1)}
                        </button>
                    ))}
                </div>
            </div>

            {/* ── Main 2-Column Layout: Calendar + Upcoming Tasks Sidebar ── */}
            <div className="tm-cal-layout">
                <div className="tm-cal-grid-card">
                    {calMode !== 'day' ? (
                        <>
                            <div className="tm-cal-weekdays">
                                {WEEKDAYS.map((wd) => (
                                    <div key={wd} className="tm-cal-weekday">{wd}</div>
                                ))}
                            </div>
                            <div className={`tm-cal-grid${calMode === 'week' ? ' is-week' : ''}`}>
                                {(calMode === 'month' ? monthGridDays : weekGridDays).map((d) => {
                                    const key = toDateKey(d);
                                    const isCurrentMonth = d.getMonth() === cursorDate.getMonth();
                                    const isToday = key === todayKey;
                                    const isSelected = key === selectedDayKey;
                                    const dayTasks = tasksByDate[key] || [];
                                    const maxVisible = calMode === 'week' ? 6 : 2;
                                    const visible = dayTasks.slice(0, maxVisible);
                                    const extra = dayTasks.length - visible.length;

                                    return (
                                        <div
                                            key={key}
                                            className={`tm-cal-cell${!isCurrentMonth && calMode === 'month' ? ' is-outside' : ''}${isToday ? ' is-today' : ''}${isSelected ? ' is-selected' : ''}`}
                                            onClick={() => setSelectedDayKey(key)}
                                        >
                                            <div className="tm-cal-day-row">
                                                <span className={`tm-cal-day-num${isToday ? ' today-pill' : ''}`}>
                                                    {d.getDate()}
                                                </span>
                                            </div>
                                            <div className="tm-cal-events">
                                                {visible.map((t) => {
                                                    const st = getStatusStyle(t);
                                                    return (
                                                        <button
                                                            key={t.id}
                                                            type="button"
                                                            className="tm-cal-event-pill"
                                                            style={{ background: st.bg, color: st.text, border: `1px solid ${st.border}` }}
                                                            title={`${t.name} (${t.status})`}
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                onView(t.id);
                                                            }}
                                                        >
                                                            <span className="tm-cal-event-dot" style={{ background: st.dot }} />
                                                            <span className="tm-cal-event-title">{t.name}</span>
                                                        </button>
                                                    );
                                                })}
                                                {extra > 0 && (
                                                    <span
                                                        className="tm-cal-more-link"
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            setSelectedDayKey(key);
                                                            setCursorDate(d);
                                                            setCalMode('day');
                                                        }}
                                                    >
                                                        +{extra} more
                                                    </span>
                                                )}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </>
                    ) : (
                        <div className="tm-cal-day-view">
                            {dayViewTasks.length === 0 ? (
                                <div className="tm-cal-day-empty">
                                    <CalendarIcon size={24} color="#94a3b8" />
                                    <p>No tasks scheduled for this day.</p>
                                </div>
                            ) : (
                                <>
                                    <div className="tm-cal-day-list">
                                        {pagedDayTasks.map((t) => {
                                            const st = getStatusStyle(t);
                                            const pr = PRIO_COLORS[t.priority] || PRIO_COLORS.Medium;
                                            return (
                                                <div key={t.id} className="tm-cal-day-item" onClick={() => onView(t.id)}>
                                                    <span className="tm-cal-event-dot" style={{ background: st.dot, width: 9, height: 9 }} />
                                                    <div style={{ flex: 1, minWidth: 0 }}>
                                                        <div style={{ fontSize: 13, fontWeight: 600, color: '#0f172a' }}>{t.name}</div>
                                                        <div style={{ fontSize: 11, color: '#64748b', marginTop: 2 }}>
                                                            #{t.taskNumber || t.referenceNumber || t.id.slice(0, 8)} · {t.assignee?.name || 'Unassigned'}
                                                        </div>
                                                    </div>
                                                    <span style={{ fontSize: 10.5, fontWeight: 700, padding: '2px 8px', borderRadius: 999, background: pr.bg, color: pr.color }}>
                                                        {t.priority}
                                                    </span>
                                                    <ArrowRight size={14} color="#94a3b8" />
                                                </div>
                                            );
                                        })}
                                    </div>
                                    {dayTotalPages > 1 && (
                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginTop: 12, paddingTop: 10, borderTop: '1px solid #e2e8f0', flexWrap: 'wrap' }}>
                                            <span style={{ fontSize: 12, color: '#64748b' }}>
                                                Showing {(safeDayPage - 1) * DAY_PAGE_SIZE + 1}–{Math.min(safeDayPage * DAY_PAGE_SIZE, dayViewTasks.length)} of {dayViewTasks.length} tasks
                                            </span>
                                            <Pagination
                                                currentPage={safeDayPage}
                                                totalPages={dayTotalPages}
                                                onPageChange={setDayPage}
                                            />
                                        </div>
                                    )}
                                </>
                            )}
                        </div>
                    )}

                    {/* ── Status Legend ── */}
                    <div className="tm-cal-legend">
                        {[
                            { label: 'To Do', color: '#3b82f6' },
                            { label: 'In Progress', color: '#ca8a04' },
                            { label: 'In Review', color: '#7c3aed' },
                            { label: 'Completed', color: '#10b981' },
                            { label: 'Overdue', color: '#dc2626' },
                        ].map((item) => (
                            <span key={item.label} className="tm-cal-legend-item">
                                <span className="tm-cal-event-dot" style={{ background: item.color }} />
                                <span>{item.label}</span>
                            </span>
                        ))}
                    </div>
                </div>

                {/* ── Right Sidebar: Upcoming Tasks ── */}
                <aside className="tm-cal-sidebar">
                    <div className="tm-cal-sidebar-header">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <Zap size={14} color="#00A99D" />
                            <span>Upcoming Tasks</span>
                        </div>
                        <button type="button" className="tm-cal-view-all" onClick={onViewAllTable}>
                            View All <ArrowRight size={12} />
                        </button>
                    </div>
                    <div className="tm-cal-upcoming-list">
                        {upcomingTasks.length === 0 ? (
                            <div style={{ padding: '24px 12px', textAlign: 'center', fontSize: 12, color: '#94a3b8' }}>
                                No upcoming tasks with deadlines.
                            </div>
                        ) : (
                            upcomingTasks.map((t) => {
                                const pr = PRIO_COLORS[t.priority] || PRIO_COLORS.Medium;
                                const dueStr = t.dueDate
                                    ? new Date(t.dueDate).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
                                    : '—';
                                return (
                                    <div key={t.id} className="tm-cal-upcoming-item" onClick={() => onView(t.id)}>
                                        <div style={{ flex: 1, minWidth: 0 }}>
                                            <span
                                                className="tm-cal-upcoming-prio"
                                                style={{ background: pr.bg, color: pr.color }}
                                            >
                                                {t.priority}
                                            </span>
                                            <div className="tm-cal-upcoming-title">{t.name}</div>
                                            <div className="tm-cal-upcoming-date">
                                                <CalendarIcon size={11} />
                                                <span>{dueStr}</span>
                                            </div>
                                        </div>
                                        <ArrowRight size={14} color="#94a3b8" style={{ flexShrink: 0 }} />
                                    </div>
                                );
                            })
                        )}
                    </div>
                </aside>
            </div>
        </div>
    );
}
