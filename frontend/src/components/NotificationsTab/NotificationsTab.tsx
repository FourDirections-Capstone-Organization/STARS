import React, { useState, useEffect, useCallback, useMemo } from 'react';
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
} from 'lucide-react';
import EmptyState from '../ui/EmptyState';
import Pagination from '../ui/Pagination';
import api from '../../api';
import { useToast } from '../Toast/Toast';
import ClientDetailModal from '../ClientManagement/ClientDetailModal';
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

export type NotificationClassification =
    | 'Task Overdues'
    | 'Deadline Warnings'
    | 'Reviews & Push Backs'
    | 'Task Assignments'
    | 'Task Completions'
    | 'Task Updates'
    | 'General Notices';

export function classifyNotification(item: NotificationRecord): NotificationClassification {
    const title = (item.title || '').toLowerCase();
    const msg = (item.message || '').toLowerCase();
    const typeStr = String(item.notificationType || item.type || '').toLowerCase();

    // 1. Prioritize explicit backend NotificationType / enum values first so task titles/messages
    //    mentioning "overdue" (e.g. "Overdue Invoice Follow-up assigned") are not misclassified.
    if (typeStr.includes('pushback') || typeStr.includes('awaitingreview') || typeStr.includes('review')) {
        return 'Reviews & Push Backs';
    }
    if (typeStr.includes('taskassigned') || typeStr.includes('template')) {
        return 'Task Assignments';
    }
    if (typeStr.includes('taskcompleted')) {
        return 'Task Completions';
    }
    if (typeStr.includes('deadlinewarning')) {
        return 'Deadline Warnings';
    }
    if (typeStr.includes('taskupdated') || typeStr.includes('taskcancelled') || typeStr.includes('resumed') || typeStr.includes('onhold')) {
        return 'Task Updates';
    }
    if (typeStr.includes('taskoverdue') || typeStr === 'overdue') {
        return 'Task Overdues';
    }

    // 2. Fallback to title/message keyword matching for generic/untyped notifications
    if (
        title.includes('push back') || title.includes('rework') || title.includes('revision') || title.includes('review') ||
        msg.includes('push back') || msg.includes('rework') || msg.includes('awaiting review')
    ) {
        return 'Reviews & Push Backs';
    }
    if (title.includes('assigned') || title.includes('assignment')) {
        return 'Task Assignments';
    }
    if (
        title.includes('completed') || title.includes('marked done') ||
        title.includes('settled') || title.includes('payment settled') ||
        msg.includes('settled in full')
    ) {
        return 'Task Completions';
    }
    if (title.includes('deadline') || msg.includes('deadline') || title.includes('approaching')) {
        return 'Deadline Warnings';
    }
    if (
        title.includes('update') || title.includes('status') || title.includes('resumed') || title.includes('hold') ||
        title.includes('cancelled') || title.includes('canceled') || title.includes('cancellation')
    ) {
        return 'Task Updates';
    }
    if (title.includes('overdue') || msg.includes('overdue')) {
        return 'Task Overdues';
    }
    return 'General Notices';
}

interface NotificationsTabProps {
    onViewTask?: (taskId: string) => void;
    canViewTasks?: boolean;
    extraNotifications?: any[];
    onViewClientDetails?: (clientAccountId: string) => void;
}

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


const NOTIF_TYPE_NAMES: Record<number, string> = {
    0: 'TaskAssigned',
    1: 'TaskUpdated',
    2: 'TaskOverdue',
    3: 'DeadlineWarning',
    4: 'PushBack',
    5: 'TaskCancelled',
    6: 'TaskResumed',
    7: 'TaskOnHold',
    8: 'TaskCompleted',
    9: 'TemplateTaskUnassigned',
};

const EMPTY_EXTRA_NOTIFICATIONS: any[] = [];

const getLocalMockNotifications = (): NotificationRecord[] => {
    if (!(import.meta.env.DEV && import.meta.env.MODE !== 'test')) return [];
    const mods = (import.meta as any).glob('./notificationsLocalMockData.ts', { eager: true }) as Record<string, any>;
    const data = mods['./notificationsLocalMockData.ts']?.LOCAL_MOCK_NOTIFICATIONS;
    return Array.isArray(data) ? data : [];
};

export const NotificationsTab: React.FC<NotificationsTabProps> = ({
    onViewTask,
    canViewTasks = true,
    extraNotifications = EMPTY_EXTRA_NOTIFICATIONS,
    onViewClientDetails,
}) => {
    const { success, error } = useToast();

    const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
    const [loading, setLoading] = useState(false);
    const [refreshing, setRefreshing] = useState(false);
    const [page, setPage] = useState(1);
    const [totalPages, setTotalPages] = useState(1);
    const [totalRecords, setTotalRecords] = useState(0);
    const [unreadCount, setUnreadCount] = useState(0);
    const [activeDetailClientId, setActiveDetailClientId] = useState<string | null>(null);
    const [isUsingMock, setIsUsingMock] = useState(false);

    const [typeFilter, setTypeFilter] = useState<
        'all' | 'overdue' | 'deadline' | 'review' | 'assigned' | 'completed' | 'update' | 'general'
    >('all');
    const [readStatusFilter, setReadStatusFilter] = useState<'all' | 'unread' | 'read'>('all');
    const [dateFilter, setDateFilter] = useState<'all' | '24h' | '7d' | '30d'>('all');
    const [groupByCategory, setGroupByCategory] = useState(false);
    const [searchTerm, setSearchTerm] = useState('');
    const PAGE_SIZE = 5;

    const mapExtraNotifications = useCallback((): NotificationRecord[] => {
        if (!Array.isArray(extraNotifications) || extraNotifications.length === 0) return [];
        return extraNotifications.map(n => {
            const tId = n.relatedEntityId || n.taskId || n.RelatedEntityId || n.TaskId ||
                (typeof n.id === 'string' && (n.id.startsWith('review-') || n.id.startsWith('overdue-'))
                    ? n.id.replace('review-', '').replace('overdue-', '')
                    : null);
            let rawType = n.type || n.notificationType || 'Notice';
            if (typeof n.id === 'string' && n.id.startsWith('review-')) rawType = 'TaskAwaitingReview';
            else if (typeof n.id === 'string' && n.id.startsWith('overdue-')) rawType = 'TaskOverdue';
            else if (n.type === 'alert') {
                const text = `${n.title || ''} ${n.message || ''}`.toLowerCase();
                rawType = text.includes('overdue') ? 'TaskOverdue' : 'Notice';
            }
            else if (n.type === 'info') rawType = 'TaskUpdated';
            else if (n.type === 'success') rawType = 'TaskCompleted';

            return {
                id: String(n.id || tId || Math.random()),
                taskId: tId,
                type: rawType,
                notificationType: rawType,
                title: n.title || n.message || 'Notification',
                message: n.description || n.message || n.title || '',
                isRead: Boolean(n.read ?? n.isRead),
                createdAt: n.createdAt || n.timestamp || new Date().toISOString(),
            };
        });
    }, [extraNotifications]);

    const fetchUnreadCount = useCallback(async () => {
        try {
            const res = await api.get('/api/Notification/unread-count');
            const extrasUnread = (extraNotifications || []).filter(n => !n.read && !n.isRead).length;
            if (res.data?.isSuccess && typeof res.data?.data === 'number') {
                setUnreadCount(res.data.data + extrasUnread);
            } else if (extrasUnread > 0) {
                setUnreadCount(extrasUnread);
            }
        } catch {
            const extrasUnread = (extraNotifications || []).filter(n => !n.read && !n.isRead).length;
            if (extrasUnread > 0) setUnreadCount(extrasUnread);
        }
    }, [extraNotifications]);

    const fetchNotifications = useCallback(async (targetPage: number, silent = false) => {
        if (!silent) setLoading(true);
        else setRefreshing(true);

        const extraMapped = mapExtraNotifications();

        try {
            const res = await api.get('/api/Notification', {
                pageNumber: targetPage,
                pageSize: PAGE_SIZE,
            });

            const json = res.data;
            const d = json?.data;
            const rawItems: any[] = Array.isArray(d?.items)
                ? d.items
                : (Array.isArray(d?.Items)
                    ? d.Items
                    : (Array.isArray(d)
                        ? d
                        : (Array.isArray(json?.data)
                            ? json.data
                            : (Array.isArray(json) ? json : d?.$values ?? []))));

            const serverMapped: NotificationRecord[] = rawItems.map((n: any) => {
                const rawType = typeof n.type === 'number'
                    ? (NOTIF_TYPE_NAMES[n.type] || 'Unknown')
                    : (n.type || n.notificationType || n.Type || n.NotificationType || 'Unknown');
                return {
                    id: String(n.id || n.notificationId || n.Id || n.NotificationId || Math.random()),
                    taskId: n.relatedTaskId || n.taskId || n.RelatedTaskId || n.TaskId || null,
                    type: rawType,
                    notificationType: rawType,
                    title: n.title || n.message || n.Title || n.Message || 'Notification',
                    message: n.message || n.title || n.Message || n.Title || '',
                    isRead: Boolean(n.isRead ?? n.IsRead),
                    createdAt: n.createdAt || n.CreatedAt || new Date().toISOString(),
                };
            });

            // Merge extra derived notifications (e.g. Awaiting Review, Overdue) with server feed
            const seen = new Set<string>();
            const combined: NotificationRecord[] = [];
            for (const item of [...extraMapped, ...serverMapped]) {
                const key = item.id;
                if (!seen.has(key)) {
                    seen.add(key);
                    combined.push(item);
                }
            }

            const localMock = combined.length === 0 ? getLocalMockNotifications() : [];
            if (localMock.length > 0) {
                setIsUsingMock(true);
                setNotifications(localMock);
                setPage(1);
                setTotalPages(Math.max(1, Math.ceil(localMock.length / PAGE_SIZE)));
                setTotalRecords(localMock.length);
                setUnreadCount(localMock.filter(n => !n.isRead).length);
            } else {
                setIsUsingMock(false);
                setNotifications(combined);
                setPage(d?.pageNumber || d?.PageNumber || targetPage);
                setTotalPages(Math.max(1, d?.totalPages || d?.TotalPages || Math.ceil(combined.length / PAGE_SIZE)));
                setTotalRecords(d?.totalCount ?? d?.TotalCount ?? combined.length);
            }
        } catch {
            if (extraMapped.length > 0) {
                setIsUsingMock(false);
                setNotifications(extraMapped);
                setTotalRecords(extraMapped.length);
                setTotalPages(Math.max(1, Math.ceil(extraMapped.length / PAGE_SIZE)));
            } else {
                const localMock = getLocalMockNotifications();
                if (localMock.length > 0) {
                    setIsUsingMock(true);
                    setNotifications(localMock);
                    setPage(1);
                    setTotalRecords(localMock.length);
                    setTotalPages(Math.max(1, Math.ceil(localMock.length / PAGE_SIZE)));
                    setUnreadCount(localMock.filter(n => !n.isRead).length);
                } else {
                    setIsUsingMock(false);
                    setNotifications([]);
                    setTotalRecords(0);
                }
            }
        } finally {
            setLoading(false);
            setRefreshing(false);
        }
    }, [mapExtraNotifications]);

    useEffect(() => {
        fetchNotifications(1);
        fetchUnreadCount();
    }, [fetchNotifications, fetchUnreadCount]);

    const isRealNotificationId = (id: string) =>
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

    const handleMarkAsRead = async (id: string, e?: React.MouseEvent) => {
        e?.stopPropagation();
        try {
            if (isRealNotificationId(id)) {
                await api.patch(`/api/Notification/${id}/read`);
            }
            setNotifications(prev => prev.map(n => n.id === id ? { ...n, isRead: true } : n));
            setUnreadCount(prev => Math.max(0, prev - 1));
            success('Notification marked as read.');
        } catch (err: any) {
            error(err?.message || 'Failed to mark as read.');
        }
    };

    const handleMarkAllAsRead = async () => {
        try {
            await api.patch('/api/Notification/read-all');
            setNotifications(prev => prev.map(n => ({ ...n, isRead: true })));
            setUnreadCount(0);
            success('All notifications marked as read.');
        } catch (err: any) {
            error(err?.message || 'Failed to mark all as read.');
        }
    };

    const handleNotificationClick = (item: NotificationRecord) => {
        if (!item.isRead) {
            handleMarkAsRead(item.id);
        }
        if (canViewTasks && item.taskId && onViewTask) {
            onViewTask(item.taskId);
        }
    };

    // Filter & Search Logic
    const filteredNotifications = useMemo(() => {
        const now = Date.now();
        return notifications.filter(item => {
            if (readStatusFilter === 'unread' && item.isRead) return false;
            if (readStatusFilter === 'read' && !item.isRead) return false;

            if (dateFilter !== 'all' && item.createdAt) {
                const createdMs = new Date(item.createdAt).getTime();
                if (!isNaN(createdMs)) {
                    const maxAgeMs =
                        dateFilter === '24h'
                            ? 24 * 60 * 60 * 1000
                            : dateFilter === '7d'
                                ? 7 * 24 * 60 * 60 * 1000
                                : 30 * 24 * 60 * 60 * 1000;
                    if (now - createdMs > maxAgeMs) return false;
                }
            }

            const classification = classifyNotification(item);
            let matchesType = true;
            if (typeFilter === 'overdue') matchesType = classification === 'Task Overdues';
            else if (typeFilter === 'deadline') matchesType = classification === 'Deadline Warnings';
            else if (typeFilter === 'review') matchesType = classification === 'Reviews & Push Backs';
            else if (typeFilter === 'assigned') matchesType = classification === 'Task Assignments';
            else if (typeFilter === 'completed') matchesType = classification === 'Task Completions';
            else if (typeFilter === 'update') matchesType = classification === 'Task Updates';
            else if (typeFilter === 'general') matchesType = classification === 'General Notices';

            const q = searchTerm.trim().toLowerCase();
            const matchesSearch = !q ||
                (item.title && item.title.toLowerCase().includes(q)) ||
                (item.message && item.message.toLowerCase().includes(q)) ||
                classification.toLowerCase().includes(q) ||
                String(item.notificationType || item.type || '').toLowerCase().includes(q);

            return matchesType && matchesSearch;
        });
    }, [notifications, typeFilter, readStatusFilter, dateFilter, searchTerm]);

    // Computed Counts by Classification for Chips & KPIs
    const classificationCounts = useMemo(() => {
        const counts = {
            overdue: 0,
            deadline: 0,
            review: 0,
            assigned: 0,
            completed: 0,
            update: 0,
            general: 0,
        };
        notifications.forEach(n => {
            const cat = classifyNotification(n);
            if (cat === 'Task Overdues') counts.overdue++;
            else if (cat === 'Deadline Warnings') counts.deadline++;
            else if (cat === 'Reviews & Push Backs') counts.review++;
            else if (cat === 'Task Assignments') counts.assigned++;
            else if (cat === 'Task Completions') counts.completed++;
            else if (cat === 'Task Updates') counts.update++;
            else counts.general++;
        });
        return counts;
    }, [notifications]);

    // Computed Counts for Tabs & Sidebar
    const kpiMetrics = useMemo(() => {
        const total = totalRecords || notifications.length;
        const unread = unreadCount || notifications.filter(n => !n.isRead).length;
        const read = Math.max(0, total - unread);

        return { total, unread, read };
    }, [totalRecords, notifications, unreadCount]);

    const getClassificationMeta = (classification: NotificationClassification) => {
        switch (classification) {
            case 'Task Overdues':
                return {
                    icon: <Flame size={16} strokeWidth={2.4} />,
                    bubbleCls: 'danger',
                    badgeCls: 'cat-badge-danger',
                    cardModifier: 'cat-overdue',
                    label: 'Task Overdue',
                };
            case 'Deadline Warnings':
                return {
                    icon: <AlertTriangle size={16} strokeWidth={2.4} />,
                    bubbleCls: 'warning',
                    badgeCls: 'cat-badge-warning',
                    cardModifier: 'cat-deadline',
                    label: 'Deadline Warning',
                };
            case 'Reviews & Push Backs':
                return {
                    icon: <RotateCcw size={16} strokeWidth={2.4} />,
                    bubbleCls: 'review',
                    badgeCls: 'cat-badge-review',
                    cardModifier: 'cat-review',
                    label: 'Push Back / Review',
                };
            case 'Task Assignments':
                return {
                    icon: <ClipboardList size={16} strokeWidth={2.4} />,
                    bubbleCls: 'teal',
                    badgeCls: 'cat-badge-teal',
                    cardModifier: 'cat-assigned',
                    label: 'Task Assignment',
                };
            case 'Task Completions':
                return {
                    icon: <CheckCircle2 size={16} strokeWidth={2.4} />,
                    bubbleCls: 'success',
                    badgeCls: 'cat-badge-success',
                    cardModifier: 'cat-completed',
                    label: 'Completed',
                };
            case 'Task Updates':
                return {
                    icon: <Info size={16} strokeWidth={2.4} />,
                    bubbleCls: 'info',
                    badgeCls: 'cat-badge-info',
                    cardModifier: 'cat-update',
                    label: 'Task Update',
                };
            default:
                return {
                    icon: <Bell size={16} strokeWidth={2.4} />,
                    bubbleCls: 'neutral',
                    badgeCls: 'cat-badge-neutral',
                    cardModifier: 'cat-general',
                    label: 'General Notice',
                };
        }
    };

    const formatTime = (isoString?: string) => {
        if (!isoString) return '—';
        const date = new Date(isoString);
        if (isNaN(date.getTime())) return '—';
        const now = new Date();
        const diffMs = now.getTime() - date.getTime();
        const diffMins = Math.floor(diffMs / 60000);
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

    // Grouping computation
    const groupedNotifications = useMemo(() => {
        const order: NotificationClassification[] = [
            'Task Overdues',
            'Deadline Warnings',
            'Reviews & Push Backs',
            'Task Assignments',
            'Task Updates',
            'Task Completions',
            'General Notices',
        ];
        const map = new Map<NotificationClassification, NotificationRecord[]>();
        order.forEach(cat => map.set(cat, []));

        filteredNotifications.forEach(item => {
            const cat = classifyNotification(item);
            if (!map.has(cat)) map.set(cat, []);
            map.get(cat)!.push(item);
        });

        return Array.from(map.entries()).filter(([_, items]) => items.length > 0);
    }, [filteredNotifications]);

    const handleClearAllFilters = () => {
        setSearchTerm('');
        setTypeFilter('all');
        setReadStatusFilter('all');
        setDateFilter('all');
    };

    const renderCard = (item: NotificationRecord) => {
        const classification = classifyNotification(item);
        const meta = getClassificationMeta(classification);
        const isClickable = Boolean(canViewTasks && item.taskId && onViewTask);
        const isAccountHandler = isAccountHandlerNotif(item.title, item.message);
        const clientCode = isAccountHandler ? extractClientAccountId(item.message, item.title) : null;

        return (
            <div
                key={item.id}
                className={`notif-row ${!item.isRead ? 'unread' : ''} ${isClickable ? 'clickable' : ''}`}
                onClick={() => handleNotificationClick(item)}
            >
                <div className={`notif-icon-bubble ${meta.bubbleCls}`}>
                    {meta.icon}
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

                        {isAccountHandler ? (
                            <button
                                type="button"
                                className="notif-row-action-link client-details-shortcut"
                                data-testid="view-client-details-shortcut"
                                onClick={(e) => {
                                    e.stopPropagation();
                                    if (!item.isRead) handleMarkAsRead(item.id);
                                    const targetId = clientCode || (item as any).clientAccountId || '';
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
                        ) : canViewTasks && item.taskId && onViewTask ? (
                            <button
                                type="button"
                                className="notif-row-action-link"
                                data-testid="notification-view-task-btn"
                                onClick={(e) => {
                                    e.stopPropagation();
                                    if (!item.isRead) handleMarkAsRead(item.id);
                                    onViewTask(item.taskId!);
                                }}
                            >
                                {(item.title?.includes('Liquidation') || item.message?.includes('liquidation') || item.title?.includes('FOMS Liquidation'))
                                    ? 'View Liquidation Task'
                                    : (item.title?.includes('Collection') || item.title?.includes('Invoice Overdue') || item.title?.includes('Overdue Alert') || item.message?.includes('Collection follow-up') || item.title?.includes('Overdue Collection'))
                                        ? 'View Collection Task'
                                        : item.title?.includes('Follow-up')
                                            ? 'View Follow-up Task'
                                            : (item.title?.includes('Cancelled') || item.title?.includes('Cancellation'))
                                                ? 'View Cancelled Order Task'
                                                : (item.title?.includes('Payment Settled') || item.title?.includes('Invoice Payment'))
                                                    ? 'View Settled Task'
                                                    : 'View Linked Task'} <ArrowRight size={12} />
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
                    <span className={`notif-badge-classification ${meta.badgeCls}`}>{meta.label}</span>
                    {isClickable && <ChevronRight size={15} className="notif-row-chevron" />}
                </div>
            </div>
        );
    };

    useEffect(() => {
        setPage(1);
    }, [typeFilter, readStatusFilter, dateFilter, searchTerm]);

    const useClientPagination = isUsingMock || notifications.length > PAGE_SIZE;
    const effectiveTotalCount = useClientPagination ? filteredNotifications.length : kpiMetrics.total;
    const effectiveTotalPages = useClientPagination
        ? Math.max(1, Math.ceil(filteredNotifications.length / PAGE_SIZE))
        : totalPages;
    const safePage = Math.min(page, effectiveTotalPages);

    const visibleNotifications = useMemo(() => {
        if (!useClientPagination) return filteredNotifications;
        const start = (safePage - 1) * PAGE_SIZE;
        return filteredNotifications.slice(start, start + PAGE_SIZE);
    }, [useClientPagination, filteredNotifications, safePage]);

    const startItem = filteredNotifications.length === 0 ? 0 : (safePage - 1) * PAGE_SIZE + 1;
    const endItem = filteredNotifications.length === 0 ? 0 : Math.min(safePage * PAGE_SIZE, effectiveTotalCount);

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
                            onChange={e => setSearchTerm(e.target.value)}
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
                            {[
                                { key: 'all' as const, label: 'All Types', count: kpiMetrics.total, icon: <LayoutGrid size={14} /> },
                                { key: 'overdue' as const, label: 'Task Overdues', count: classificationCounts.overdue, icon: <Flame size={14} /> },
                                { key: 'deadline' as const, label: 'Deadline Warnings', count: classificationCounts.deadline, icon: <AlertTriangle size={14} /> },
                                { key: 'review' as const, label: 'Reviews & Push Back', count: classificationCounts.review, icon: <RotateCcw size={14} /> },
                                { key: 'assigned' as const, label: 'Assignments', count: classificationCounts.assigned, icon: <ClipboardList size={14} /> },
                                { key: 'update' as const, label: 'Task Updates', count: classificationCounts.update, icon: <Info size={14} /> },
                                { key: 'completed' as const, label: 'Completed', count: classificationCounts.completed, icon: <CheckCircle2 size={14} /> },
                                { key: 'general' as const, label: 'General Notices', count: classificationCounts.general, icon: <Bell size={14} /> },
                            ].map(item => (
                                <button
                                    key={item.key}
                                    type="button"
                                    className={`notif-type-item ${typeFilter === item.key ? 'active' : ''}`}
                                    onClick={() => setTypeFilter(item.key)}
                                >
                                    <span className="notif-type-item-left">
                                        {item.icon}
                                        <span className="notif-type-item-label">{item.label}</span>
                                    </span>
                                    <span className="notif-type-count">{item.count}</span>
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
                                onChange={e => setDateFilter(e.target.value as 'all' | '24h' | '7d' | '30d')}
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
                                <span>All Notifications</span>
                                <span className="notif-status-count">{kpiMetrics.total}</span>
                            </button>
                            <button
                                type="button"
                                className={`notif-status-tab ${readStatusFilter === 'unread' ? 'active' : ''}`}
                                onClick={() => setReadStatusFilter('unread')}
                            >
                                <span className="notif-dot unread" />
                                <span>Unread</span>
                                <span className="notif-status-count">{kpiMetrics.unread}</span>
                            </button>
                            <button
                                type="button"
                                className={`notif-status-tab ${readStatusFilter === 'read' ? 'active' : ''}`}
                                onClick={() => setReadStatusFilter('read')}
                            >
                                <span className="notif-dot read" />
                                <span>Read</span>
                                <span className="notif-status-count">{kpiMetrics.read}</span>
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
                                disabled={kpiMetrics.unread === 0 || loading}
                                title="Mark all notifications as read"
                            >
                                <CheckCheck size={14} />
                                <span>Mark All as Read</span>
                            </button>
                            <button
                                type="button"
                                className="notif-btn-refresh"
                                onClick={() => {
                                    fetchNotifications(page, true);
                                    fetchUnreadCount();
                                }}
                                disabled={loading || refreshing}
                                title="Refresh notifications"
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
                    ) : filteredNotifications.length === 0 ? (
                        <div style={{ padding: '40px 20px' }}>
                            <EmptyState
                                icon={<Bell size={28} />}
                                message={searchTerm || typeFilter !== 'all' || readStatusFilter !== 'all' || dateFilter !== 'all'
                                    ? 'No notifications match your filters or search.'
                                    : 'You have no notifications at this time.'}
                            />
                        </div>
                    ) : groupByCategory ? (
                        <div className="notif-grouped-container">
                            {groupedNotifications.map(([category, items]) => {
                                const meta = getClassificationMeta(category);
                                const unreadInGroup = items.filter(i => !i.isRead).length;

                                return (
                                    <div key={category} className="notif-category-group">
                                        <div className="notif-category-header">
                                            <div className="notif-category-title-wrap">
                                                <span className={`notif-category-icon ${meta.bubbleCls}`}>{meta.icon}</span>
                                                <span className="notif-category-title">{category}</span>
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
                            {visibleNotifications.map(renderCard)}
                        </div>
                    )}

                    {/* Bottom Summary & Pagination */}
                    <div className="notif-main-footer">
                        <span className="notif-footer-summary">
                            Showing <strong>{startItem}–{endItem}</strong> of <strong>{effectiveTotalCount}</strong> notifications
                        </span>
                        {effectiveTotalPages > 1 && (
                            <div className="notif-pagination-wrap">
                                <Pagination
                                    currentPage={safePage}
                                    totalPages={effectiveTotalPages}
                                    onPageChange={p => {
                                        if (useClientPagination) {
                                            setPage(p);
                                        } else {
                                            fetchNotifications(p);
                                        }
                                    }}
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
