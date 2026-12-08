import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
    Bell,
    CheckCheck,
    Clock,
    CheckCircle2,
    AlertTriangle,
    ArrowRight,
    RefreshCw,
    X,
    Search,
    ClipboardList,
    Info,
    Flame,
    Loader2,
    Layers,
    RotateCcw,
    Building2,
    Calendar,
    ChevronRight,
    LayoutGrid,
    ShieldAlert,
    Megaphone,
    MonitorSmartphone,
} from 'lucide-react';
import EmptyState from '../ui/EmptyState';
import Pagination from '../ui/Pagination';
import api from '../../api';
import { useToast } from '../Toast/Toast';
import ClientDetailModal from '../ClientManagement/ClientDetailModal';
import {
    NOTIFICATION_CATEGORIES,
    NOTIFICATION_CATEGORY_KEYS,
    type NotificationCategoryKey,
    type NotificationFilterKey,
    dispatchNotificationsUpdated,
    getNotificationCategory,
    normalizeNotificationType,
    subscribeNotificationsUpdated,
} from './notificationMapper';
import './NotificationsTab.css';


export interface NotificationRecord {
    id: string;
    notificationId?: string;
    taskId?: string | null;
    relatedTaskId?: string | null;
    notificationType?: string;
    type?: string | number;
    title?: string;
    message?: string;
    isRead: boolean;
    createdAt: string;
}

/** Category of a notification record (delegates to the shared mapper). */
export function classifyNotification(item: NotificationRecord): NotificationCategoryKey {
    return getNotificationCategory(
        item.notificationType ?? item.type,
        item.title,
        item.taskId ?? item.relatedTaskId ?? null,
    );
}

interface NotificationsTabProps {
    onViewTask?: (taskId: string) => void;
    canViewTasks?: boolean;
    onViewClientDetails?: (clientAccountId: string) => void;
    /** Opens the Sessions tab ("Review Sessions" on Security & Logins notifications). */
    onViewSessions?: () => void;
}

interface NotificationSummary {
    totalCount: number;
    unreadCount: number;
    readCount: number;
    categoryCounts: Record<string, number>;
}

type ReadStatusFilter = 'all' | 'unread' | 'read';
type DateFilter = 'all' | '24h' | '7d' | '30d';

const PAGE_SIZE = 10;
const SEARCH_DEBOUNCE_MS = 300;
/** Tags the refresh events this tab dispatches so it does not refetch on its own signal. */
const TAB_EVENT_SOURCE = 'notifications-tab';

const DATE_WINDOW_MS: Record<Exclude<DateFilter, 'all'>, number> = {
    '24h': 24 * 60 * 60 * 1000,
    '7d': 7 * 24 * 60 * 60 * 1000,
    '30d': 30 * 24 * 60 * 60 * 1000,
};

const CATEGORY_ICONS: Record<NotificationCategoryKey, (size: number) => React.ReactNode> = {
    security: size => <ShieldAlert size={size} strokeWidth={2.4} />,
    overdue: size => <Flame size={size} strokeWidth={2.4} />,
    deadline: size => <AlertTriangle size={size} strokeWidth={2.4} />,
    review: size => <RotateCcw size={size} strokeWidth={2.4} />,
    assigned: size => <ClipboardList size={size} strokeWidth={2.4} />,
    update: size => <Info size={size} strokeWidth={2.4} />,
    completed: size => <CheckCircle2 size={size} strokeWidth={2.4} />,
    announcement: size => <Megaphone size={size} strokeWidth={2.4} />,
};

const isAccountHandlerNotif = (title?: string, msg?: string): boolean => {
    const t = (title || '').toLowerCase();
    const m = (msg || '').toLowerCase();
    return (
        t.includes('account handler') ||
        t.includes('unmatched foms') ||
        m.includes('account handler') ||
        m.includes('unrecognized account handler') ||
        m.includes('no matching employee was found in stars')
    );
};

const extractClientAccountId = (msg?: string, title?: string): string | null => {
    const text = `${title || ''} ${msg || ''}`;
    const m1 = text.match(/Client account '([^']+)'/i);
    if (m1) return m1[1];
    const m2 = text.match(/Client ([A-Za-z0-9_-]+) was synchronized/i);
    if (m2) return m2[1];
    const m3 = text.match(/Client '([^']+)'/i);
    if (m3) return m3[1];
    const m4 = text.match(/Client ([A-Za-z0-9_-]+)/i);
    if (m4) return m4[1];
    return null;
};

const getTaskActionLabel = (item: NotificationRecord): string => {
    const title = item.title || '';
    const message = item.message || '';
    if (title.includes('Liquidation') || message.includes('liquidation')) return 'View Liquidation Task';
    if (
        title.includes('Collection') || title.includes('Invoice Overdue') || title.includes('Overdue Alert') ||
        message.includes('Collection follow-up')
    ) return 'View Collection Task';
    if (title.includes('Follow-up')) return 'View Follow-up Task';
    if (title.includes('Cancelled') || title.includes('Cancellation')) return 'View Cancelled Order Task';
    if (title.includes('Payment Settled') || title.includes('Invoice Payment')) return 'View Settled Task';
    return 'View Linked Task';
};

const mapApiRecord = (n: any): NotificationRecord => {
    const typeName = normalizeNotificationType(n?.type ?? n?.notificationType ?? n?.Type);
    return {
        id: String(n?.id ?? n?.notificationId ?? n?.Id ?? ''),
        taskId: n?.relatedTaskId ?? n?.taskId ?? n?.RelatedTaskId ?? null,
        type: typeName,
        notificationType: typeName,
        title: n?.title || n?.Title || n?.message || 'Notification',
        message: n?.message || n?.Message || '',
        isRead: Boolean(n?.isRead ?? n?.IsRead),
        createdAt: n?.createdAt || n?.CreatedAt || '',
    };
};

const mapSummary = (s: any): NotificationSummary | null => {
    if (!s || typeof s !== 'object') return null;
    const counts = s.categoryCounts ?? s.CategoryCounts ?? {};
    return {
        totalCount: Number(s.totalCount ?? s.TotalCount ?? 0),
        unreadCount: Number(s.unreadCount ?? s.UnreadCount ?? 0),
        readCount: Number(s.readCount ?? s.ReadCount ?? 0),
        categoryCounts: typeof counts === 'object' && counts !== null ? counts : {},
    };
};

const isRealNotificationId = (id: string) =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

const formatTime = (isoString?: string) => {
    if (!isoString) return '—';
    const date = new Date(isoString);
    if (isNaN(date.getTime())) return '—';
    const diffMins = Math.floor((Date.now() - date.getTime()) / 60000);
    const diffHours = Math.floor(diffMins / 60);
    const diffDays = Math.floor(diffHours / 24);

    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;
    if (diffDays === 1) return 'Yesterday';
    if (diffDays < 7) return `${diffDays}d ago`;

    return date.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
    });
};

export const NotificationsTab: React.FC<NotificationsTabProps> = ({
    onViewTask,
    canViewTasks = true,
    onViewClientDetails,
    onViewSessions,
}) => {
    const { success, error } = useToast();

    const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
    const [summary, setSummary] = useState<NotificationSummary | null>(null);
    const [loading, setLoading] = useState(false);
    const [refreshing, setRefreshing] = useState(false);
    const [loadFailed, setLoadFailed] = useState(false);
    const [page, setPage] = useState(1);
    const [totalPages, setTotalPages] = useState(1);
    const [totalCount, setTotalCount] = useState(0);
    const [activeDetailClientId, setActiveDetailClientId] = useState<string | null>(null);

    const [typeFilter, setTypeFilter] = useState<NotificationFilterKey>('all');
    const [readStatusFilter, setReadStatusFilter] = useState<ReadStatusFilter>('all');
    const [dateFilter, setDateFilter] = useState<DateFilter>('all');
    const [groupByCategory, setGroupByCategory] = useState(false);
    const [searchTerm, setSearchTerm] = useState('');
    const [debouncedSearch, setDebouncedSearch] = useState('');

    // Only the latest request may update state (filters can change faster than responses arrive)
    const requestSeq = useRef(0);
    const pageRef = useRef(1);
    pageRef.current = page;

    useEffect(() => {
        const trimmed = searchTerm.trim();
        if (trimmed === debouncedSearch) return;
        const t = setTimeout(() => setDebouncedSearch(trimmed), SEARCH_DEBOUNCE_MS);
        return () => clearTimeout(t);
    }, [searchTerm, debouncedSearch]);

    /** One request: the filtered page plus the sidebar and status counts (includeCounts). */
    const fetchNotifications = useCallback(async (targetPage: number, silent = false) => {
        const seq = ++requestSeq.current;
        if (silent) setRefreshing(true);
        else setLoading(true);

        const params: Record<string, string | number | boolean> = {
            pageNumber: targetPage,
            pageSize: PAGE_SIZE,
            includeCounts: true,
        };
        if (typeFilter !== 'all') params.category = typeFilter;
        if (readStatusFilter !== 'all') params.isRead = readStatusFilter === 'read';
        if (dateFilter !== 'all') params.dateFrom = new Date(Date.now() - DATE_WINDOW_MS[dateFilter]).toISOString();
        if (debouncedSearch) params.search = debouncedSearch;

        try {
            const res = await api.get('/api/Notification', params);
            if (seq !== requestSeq.current) return;

            const json = res?.data;
            const d = json?.data;
            const rawItems: any[] = Array.isArray(d?.items) ? d.items : (Array.isArray(d?.Items) ? d.Items : []);
            const records = rawItems.map(mapApiRecord);
            const serverTotal = Number(d?.totalCount ?? d?.TotalCount ?? records.length);
            const serverPages = Number(d?.totalPages ?? d?.TotalPages ?? Math.ceil(serverTotal / PAGE_SIZE));

            setNotifications(records);
            setSummary(mapSummary(d?.summary ?? d?.Summary));
            setTotalCount(serverTotal);
            setTotalPages(Math.max(1, serverPages || 1));
            setPage(Number(d?.pageNumber ?? d?.PageNumber ?? targetPage) || targetPage);
            setLoadFailed(json?.isSuccess === false);
        } catch {
            if (seq !== requestSeq.current) return;
            setNotifications([]);
            setTotalCount(0);
            setTotalPages(1);
            setLoadFailed(true);
        } finally {
            if (seq === requestSeq.current) {
                setLoading(false);
                setRefreshing(false);
            }
        }
    }, [typeFilter, readStatusFilter, dateFilter, debouncedSearch]);

    // Any filter change restarts from page 1
    useEffect(() => {
        void fetchNotifications(1);
    }, [fetchNotifications]);

    // Refresh in place when notifications change elsewhere (live login alert, header actions)
    const fetchRef = useRef(fetchNotifications);
    fetchRef.current = fetchNotifications;
    useEffect(() => subscribeNotificationsUpdated(detail => {
        if ((detail as any)?.source === TAB_EVENT_SOURCE) return;
        void fetchRef.current(pageRef.current, true);
    }), []);

    const announceChange = () => dispatchNotificationsUpdated({ source: TAB_EVENT_SOURCE });

    const handleMarkAsRead = async (id: string, e?: React.MouseEvent) => {
        e?.stopPropagation();
        try {
            if (isRealNotificationId(id)) {
                await api.patch(`/api/Notification/${id}/read`);
            }
            setNotifications(prev => prev.map(n => n.id === id ? { ...n, isRead: true } : n));
            success('Notification marked as read.');
            announceChange();
            void fetchNotifications(page, true);
        } catch (err: any) {
            error(err?.message || 'Failed to mark as read.');
        }
    };

    const handleMarkAllAsRead = async () => {
        try {
            await api.patch('/api/Notification/read-all');
            setNotifications(prev => prev.map(n => ({ ...n, isRead: true })));
            success('All notifications marked as read.');
            announceChange();
            void fetchNotifications(1, true);
        } catch (err: any) {
            error(err?.message || 'Failed to mark all as read.');
        }
    };

    const handleNotificationClick = (item: NotificationRecord) => {
        if (!item.isRead) {
            void handleMarkAsRead(item.id);
        }
        const category = classifyNotification(item);
        if (category === 'security') {
            onViewSessions?.();
            return;
        }
        if (canViewTasks && item.taskId && onViewTask) {
            onViewTask(item.taskId);
        }
    };

    // Status tab counts ignore the read filter; category counts honour it (see NotificationSummaryDTO)
    const statusCounts = useMemo(() => {
        if (summary) {
            return { total: summary.totalCount, unread: summary.unreadCount, read: summary.readCount };
        }
        const unread = notifications.filter(n => !n.isRead).length;
        return { total: totalCount, unread, read: Math.max(0, totalCount - unread) };
    }, [summary, notifications, totalCount]);

    const categoryCount = (key: NotificationFilterKey): number => {
        const value = summary?.categoryCounts?.[key];
        if (typeof value === 'number') return value;
        return key === 'all' ? totalCount : 0;
    };

    const groupedNotifications = useMemo(() => {
        const map = new Map<NotificationCategoryKey, NotificationRecord[]>();
        NOTIFICATION_CATEGORY_KEYS.forEach(key => map.set(key, []));
        notifications.forEach(item => map.get(classifyNotification(item))!.push(item));
        return Array.from(map.entries()).filter(([, items]) => items.length > 0);
    }, [notifications]);

    const hasActiveFilters = Boolean(searchTerm) || typeFilter !== 'all' || readStatusFilter !== 'all' || dateFilter !== 'all';

    const handleClearAllFilters = () => {
        setSearchTerm('');
        setDebouncedSearch('');
        setTypeFilter('all');
        setReadStatusFilter('all');
        setDateFilter('all');
    };

    const renderCard = (item: NotificationRecord) => {
        const category = classifyNotification(item);
        const meta = NOTIFICATION_CATEGORIES[category];
        const isSecurity = category === 'security';
        const opensTask = Boolean(canViewTasks && item.taskId && onViewTask);
        const isClickable = isSecurity ? Boolean(onViewSessions) : opensTask;
        const isAccountHandler = !isSecurity && isAccountHandlerNotif(item.title, item.message);
        const clientCode = isAccountHandler ? extractClientAccountId(item.message, item.title) : null;

        return (
            <div
                key={item.id}
                className={`notif-row cat-${category} ${!item.isRead ? 'unread' : ''} ${isClickable ? 'clickable' : ''}`}
                data-category={category}
                onClick={() => handleNotificationClick(item)}
            >
                <div className={`notif-icon-bubble ${meta.tone}`}>
                    {CATEGORY_ICONS[category](16)}
                </div>

                <div className="notif-row-main">
                    <div className="notif-row-title-line">
                        <h4 className="notif-row-title">{item.title}</h4>
                    </div>

                    <div className="notif-row-message">
                        {item.message}
                    </div>

                    <div className="notif-row-meta">
                        <span className="notif-row-time" title={item.createdAt}>
                            <Clock size={11} />
                            {formatTime(item.createdAt)}
                        </span>

                        {isSecurity ? (
                            onViewSessions ? (
                                <button
                                    type="button"
                                    className="notif-row-action-link security-sessions-shortcut"
                                    data-testid="notification-review-sessions-btn"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        if (!item.isRead) void handleMarkAsRead(item.id);
                                        onViewSessions();
                                    }}
                                >
                                    <MonitorSmartphone size={12} />
                                    <span>Review Sessions</span>
                                    <ArrowRight size={12} />
                                </button>
                            ) : null
                        ) : isAccountHandler ? (
                            <button
                                type="button"
                                className="notif-row-action-link client-details-shortcut"
                                data-testid="view-client-details-shortcut"
                                onClick={(e) => {
                                    e.stopPropagation();
                                    if (!item.isRead) void handleMarkAsRead(item.id);
                                    const targetId = clientCode || '';
                                    if (onViewClientDetails) {
                                        onViewClientDetails(targetId);
                                    } else {
                                        setActiveDetailClientId(targetId);
                                    }
                                }}
                            >
                                <Building2 size={12} />
                                <span>View Client Details</span>
                                <ArrowRight size={12} />
                            </button>
                        ) : opensTask ? (
                            <button
                                type="button"
                                className="notif-row-action-link"
                                data-testid="notification-view-task-btn"
                                onClick={(e) => {
                                    e.stopPropagation();
                                    if (!item.isRead) void handleMarkAsRead(item.id);
                                    onViewTask!(item.taskId!);
                                }}
                            >
                                {getTaskActionLabel(item)} <ArrowRight size={12} />
                            </button>
                        ) : null}

                        {!item.isRead && (
                            <button
                                type="button"
                                className="notif-row-mark-read"
                                onClick={(e) => handleMarkAsRead(item.id, e)}
                            >
                                <CheckCircle2 size={11} />
                                Mark as read
                            </button>
                        )}
                    </div>
                </div>

                <div className="notif-row-right">
                    <span className={`notif-badge-classification cat-badge-${meta.tone}`}>{meta.badgeLabel}</span>
                    {isClickable && <ChevronRight size={15} className="notif-row-chevron" />}
                </div>
            </div>
        );
    };

    const startItem = notifications.length === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
    const endItem = notifications.length === 0 ? 0 : Math.min(startItem + notifications.length - 1, totalCount);

    const sidebarItems: { key: NotificationFilterKey; label: string; icon: React.ReactNode }[] = [
        { key: 'all', label: 'All Notifications', icon: <LayoutGrid size={14} /> },
        ...NOTIFICATION_CATEGORY_KEYS.map(key => ({
            key,
            label: NOTIFICATION_CATEGORIES[key].label,
            icon: CATEGORY_ICONS[key](14),
        })),
    ];

    return (
        <div className="notif-tab-container">
            <div className="notif-layout">
                {/* ── Left Sidebar Filters ── */}
                <aside className="notif-sidebar-card">
                    <div className="notif-search-wrap">
                        <Search size={14} className="notif-search-icon" />
                        <input
                            type="text"
                            className="notif-search-input"
                            placeholder="Search notifications..."
                            value={searchTerm}
                            maxLength={100}
                            onChange={e => setSearchTerm(e.target.value)}
                            aria-label="Search notifications"
                        />
                        {searchTerm && (
                            <button
                                type="button"
                                className="notif-search-clear"
                                onClick={() => setSearchTerm('')}
                                aria-label="Clear search"
                            >
                                <X size={13} />
                            </button>
                        )}
                    </div>

                    <div className="notif-sidebar-section">
                        <div className="notif-sidebar-header">
                            <span className="notif-sidebar-title">Filter by Type</span>
                            <button
                                type="button"
                                className="notif-clear-all-btn"
                                onClick={handleClearAllFilters}
                            >
                                Clear All
                            </button>
                        </div>

                        <div className="notif-type-list">
                            {sidebarItems.map(item => (
                                <button
                                    key={item.key}
                                    type="button"
                                    className={`notif-type-item ${typeFilter === item.key ? 'active' : ''}`}
                                    data-testid={`notif-filter-${item.key}`}
                                    aria-pressed={typeFilter === item.key}
                                    onClick={() => setTypeFilter(item.key)}
                                >
                                    <span className="notif-type-item-left">
                                        {item.icon}
                                        <span className="notif-type-item-label">{item.label}</span>
                                    </span>
                                    <span className="notif-type-count">{categoryCount(item.key)}</span>
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="notif-sidebar-section">
                        <div className="notif-sidebar-header">
                            <span className="notif-sidebar-title">Filter by Date</span>
                        </div>
                        <div className="notif-date-select-wrap">
                            <Calendar size={14} className="notif-date-icon" />
                            <select
                                className="notif-date-select"
                                value={dateFilter}
                                onChange={e => setDateFilter(e.target.value as DateFilter)}
                                aria-label="Filter by Date"
                            >
                                <option value="all">All Time</option>
                                <option value="24h">Last 24 Hours</option>
                                <option value="7d">Last 7 Days</option>
                                <option value="30d">Last 30 Days</option>
                            </select>
                        </div>
                    </div>
                </aside>

                {/* ── Right Main Notifications Card ── */}
                <div className="notif-main-card">
                    {/* Top Status Tabs & Actions */}
                    <div className="notif-main-toolbar">
                        <div className="notif-status-tabs">
                            <button
                                type="button"
                                className={`notif-status-tab ${readStatusFilter === 'all' ? 'active' : ''}`}
                                onClick={() => setReadStatusFilter('all')}
                            >
                                <Bell size={13} />
                                <span>All</span>
                                <span className="notif-status-count">{statusCounts.total}</span>
                            </button>
                            <button
                                type="button"
                                className={`notif-status-tab ${readStatusFilter === 'unread' ? 'active' : ''}`}
                                onClick={() => setReadStatusFilter('unread')}
                            >
                                <span className="notif-dot unread" />
                                <span>Unread</span>
                                <span className="notif-status-count" data-testid="notif-unread-count">{statusCounts.unread}</span>
                            </button>
                            <button
                                type="button"
                                className={`notif-status-tab ${readStatusFilter === 'read' ? 'active' : ''}`}
                                onClick={() => setReadStatusFilter('read')}
                            >
                                <span className="notif-dot read" />
                                <span>Read</span>
                                <span className="notif-status-count">{statusCounts.read}</span>
                            </button>
                        </div>

                        <div className="notif-toolbar-actions">
                            <button
                                type="button"
                                className={`notif-btn-grouping ${groupByCategory ? 'active' : ''}`}
                                onClick={() => setGroupByCategory(p => !p)}
                                title="Group notifications by category"
                            >
                                <Layers size={13} />
                                <span>{groupByCategory ? 'Grouped' : 'Group'}</span>
                            </button>
                            <button
                                type="button"
                                className="notif-btn-readall"
                                onClick={handleMarkAllAsRead}
                                disabled={statusCounts.unread === 0 || loading}
                                title="Mark all notifications as read"
                            >
                                <CheckCheck size={14} />
                                <span>Mark All as Read</span>
                            </button>
                            <button
                                type="button"
                                className="notif-btn-refresh"
                                onClick={() => void fetchNotifications(page, true)}
                                disabled={loading || refreshing}
                                title="Refresh notifications"
                                aria-label="Refresh notifications"
                            >
                                <RefreshCw size={14} className={refreshing ? 'spin-icon' : ''} />
                            </button>
                        </div>
                    </div>

                    {/* Feed List */}
                    {loading ? (
                        <div style={{ padding: '48px 0', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
                            <Loader2 size={24} className="spin-icon" style={{ color: 'var(--teal, #00A99D)' }} />
                            <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>Loading notifications…</span>
                        </div>
                    ) : notifications.length === 0 ? (
                        <div style={{ padding: '40px 20px' }}>
                            <EmptyState
                                icon={<Bell size={28} />}
                                message={loadFailed
                                    ? 'Notifications could not be loaded. Try refreshing.'
                                    : hasActiveFilters
                                        ? 'No notifications match your filters or search.'
                                        : 'You have no notifications at this time.'}
                            />
                        </div>
                    ) : groupByCategory ? (
                        <div className="notif-grouped-container">
                            {groupedNotifications.map(([category, items]) => {
                                const meta = NOTIFICATION_CATEGORIES[category];
                                const unreadInGroup = items.filter(i => !i.isRead).length;

                                return (
                                    <div key={category} className="notif-category-group">
                                        <div className="notif-category-header">
                                            <div className="notif-category-title-wrap">
                                                <span className={`notif-category-icon ${meta.tone}`}>{CATEGORY_ICONS[category](16)}</span>
                                                <span className="notif-category-title">{meta.label}</span>
                                                <span className="notif-category-count">{items.length}</span>
                                                {unreadInGroup > 0 && (
                                                    <span className="notif-category-unread">{unreadInGroup} new</span>
                                                )}
                                            </div>
                                        </div>
                                        <div className="notif-feed-list">
                                            {items.map(renderCard)}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    ) : (
                        <div className="notif-feed-list">
                            {notifications.map(renderCard)}
                        </div>
                    )}

                    {/* Bottom Summary & Pagination */}
                    <div className="notif-main-footer">
                        <span className="notif-footer-summary">
                            Showing <strong>{startItem}–{endItem}</strong> of <strong>{totalCount}</strong> notifications
                        </span>
                        {totalPages > 1 && (
                            <div className="notif-pagination-wrap">
                                <Pagination
                                    currentPage={Math.min(page, totalPages)}
                                    totalPages={totalPages}
                                    onPageChange={p => void fetchNotifications(p)}
                                />
                            </div>
                        )}
                    </div>
                </div>
            </div>

            {/* ── In-App Client Detail Modal (Triggered via Missing Handler Shortcut) ── */}
            {activeDetailClientId && (
                <ClientDetailModal
                    isOpen={Boolean(activeDetailClientId)}
                    client={{
                        id: '',
                        clientAccountId: activeDetailClientId,
                        clientName: activeDetailClientId,
                        status: 'Active',
                        lastSyncedAt: new Date().toISOString(),
                    }}
                    onClose={() => setActiveDetailClientId(null)}
                />
            )}
        </div>
    );
};


export default NotificationsTab;
