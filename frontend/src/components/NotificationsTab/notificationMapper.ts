/**
 * Single source of truth for notification types and categories on the frontend.
 * Mirrors backend/Modules/Notifications/NotificationCategoryMapper.cs: every category key maps to
 * NotificationType values that the backend actually emits, so no filter is permanently empty.
 * Used by NotificationsTab, GlobalHeader (through the dashboards) and the login-alert poll.
 */
import type { NotificationItem, NotificationSeverity } from '../notificationTypes';

/** Backend NotificationType enum (stored as integer; serialized as its name). */
export const NOTIF_TYPE_NAMES: Record<number, string> = {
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
    10: 'Announcement',
    11: 'SecurityAlert',
};

export type NotificationCategoryKey =
    | 'security'
    | 'overdue'
    | 'deadline'
    | 'review'
    | 'assigned'
    | 'update'
    | 'completed'
    | 'announcement';

export type NotificationFilterKey = 'all' | NotificationCategoryKey;

/** Visual tone; NotificationsTab.css has a matching icon-bubble and badge class for each. */
export type NotificationTone =
    | 'security'
    | 'danger'
    | 'warning'
    | 'review'
    | 'teal'
    | 'info'
    | 'success'
    | 'announcement';

export interface NotificationCategoryMeta {
    key: NotificationCategoryKey;
    /** Sidebar and group-header label */
    label: string;
    /** Card badge label */
    badgeLabel: string;
    tone: NotificationTone;
    /** NotificationType names in this category */
    types: readonly string[];
}

export const NOTIFICATION_CATEGORIES: Record<NotificationCategoryKey, NotificationCategoryMeta> = {
    security: { key: 'security', label: 'Security & Logins', badgeLabel: 'Security Alert', tone: 'security', types: ['SecurityAlert'] },
    overdue: { key: 'overdue', label: 'Overdue Tasks', badgeLabel: 'Task Overdue', tone: 'danger', types: ['TaskOverdue'] },
    deadline: { key: 'deadline', label: 'Deadline Warnings', badgeLabel: 'Deadline Warning', tone: 'warning', types: ['DeadlineWarning'] },
    review: { key: 'review', label: 'Rework & Push Backs', badgeLabel: 'Rework / Push Back', tone: 'review', types: ['PushBack'] },
    assigned: { key: 'assigned', label: 'Task Assignments', badgeLabel: 'Task Assignment', tone: 'teal', types: ['TaskAssigned', 'TemplateTaskUnassigned'] },
    update: { key: 'update', label: 'Task Updates', badgeLabel: 'Task Update', tone: 'info', types: ['TaskUpdated', 'TaskCancelled', 'TaskResumed', 'TaskOnHold'] },
    completed: { key: 'completed', label: 'Task Completions', badgeLabel: 'Completed', tone: 'success', types: ['TaskCompleted'] },
    announcement: { key: 'announcement', label: 'Announcements', badgeLabel: 'Announcement', tone: 'announcement', types: ['Announcement'] },
};

/** Sidebar order, excluding "all" (same order as NotificationCategoryMapper.CategoryKeys). */
export const NOTIFICATION_CATEGORY_KEYS: readonly NotificationCategoryKey[] = [
    'security', 'overdue', 'deadline', 'review', 'assigned', 'update', 'completed', 'announcement',
];

const TYPE_TO_CATEGORY: Record<string, NotificationCategoryKey> = Object.fromEntries(
    NOTIFICATION_CATEGORY_KEYS.flatMap(key => NOTIFICATION_CATEGORIES[key].types.map(t => [t.toLowerCase(), key]))
);

/** Normalizes a NotificationType from the API (number or name, any casing) to its enum name. */
export function normalizeNotificationType(raw: unknown): string {
    if (typeof raw === 'number') return NOTIF_TYPE_NAMES[raw] ?? 'Unknown';
    if (typeof raw === 'string' && raw.trim() !== '') {
        const trimmed = raw.trim();
        if (/^\d+$/.test(trimmed)) return NOTIF_TYPE_NAMES[Number(trimmed)] ?? 'Unknown';
        const known = Object.values(NOTIF_TYPE_NAMES).find(name => name.toLowerCase() === trimmed.toLowerCase());
        return known ?? trimmed;
    }
    return 'Unknown';
}

const isLegacyReworkTitle = (title?: string | null) => title === 'Task Returned for Rework';

const isLegacyAnnouncementTitle = (title?: string | null) =>
    typeof title === 'string'
    && (title.startsWith('Announcement: ') || title.startsWith('[URGENT] ') || title.startsWith('[IMPORTANT] '));

/**
 * Category of a notification. Title and related task only matter for rows written before PushBack and
 * Announcement were emitted (same fallback as the backend). Unknown types fall back to "update".
 */
export function getNotificationCategory(
    type: unknown,
    title?: string | null,
    relatedTaskId?: string | null,
): NotificationCategoryKey {
    const name = normalizeNotificationType(type);
    if (name === 'TaskUpdated' && isLegacyReworkTitle(title)) return 'review';
    if (name === 'TaskAssigned' && !relatedTaskId && isLegacyAnnouncementTitle(title)) return 'announcement';
    return TYPE_TO_CATEGORY[name.toLowerCase()] ?? 'update';
}

const CATEGORY_SEVERITY: Record<NotificationCategoryKey, NotificationSeverity> = {
    security: 'alert',
    overdue: 'alert',
    deadline: 'alert',
    review: 'alert',
    assigned: 'info',
    update: 'info',
    completed: 'success',
    announcement: 'system',
};

const formatHeaderTimestamp = (createdDate: Date) =>
    isNaN(createdDate.getTime())
        ? ''
        : createdDate.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/**
 * Maps a GET /api/Notification row to the GlobalHeader item shape. Shared by all dashboards so the
 * header dropdown and the Notifications tab classify every row the same way.
 */
export function mapApiNotificationToHeaderItem(n: any): NotificationItem {
    const typeName = normalizeNotificationType(n?.type ?? n?.notificationType ?? n?.Type);
    const rawTitle: string = n?.title || n?.Title || '';
    const rawMsg: string = n?.message || n?.Message || n?.description || n?.Description || '';
    const titleText = rawTitle || rawMsg || 'Notification';
    const descText = rawTitle && rawMsg ? rawMsg : (n?.description || n?.Description || '');
    const relatedTaskId: string | undefined = n?.relatedTaskId ?? n?.taskId ?? n?.RelatedTaskId ?? undefined;
    const category = getNotificationCategory(typeName, rawTitle, relatedTaskId);

    const createdAt: string = n?.createdAt ?? n?.CreatedAt ?? '';
    const createdDate = new Date(createdAt);
    const isToday = createdDate.toDateString() === new Date().toDateString();
    const isFollowUp = titleText.includes('Follow-up');

    let severity: NotificationSeverity = isFollowUp ? 'alert' : CATEGORY_SEVERITY[category];
    if (typeName === 'TaskCancelled') severity = 'system';

    let actionLabel: string | undefined;
    let relatedEntityType: NotificationItem['relatedEntityType'];
    if (category === 'security') {
        actionLabel = 'Review Sessions';
        relatedEntityType = 'session';
    } else if (relatedTaskId) {
        actionLabel = isFollowUp ? 'View Follow-up' : 'View Task';
        relatedEntityType = 'task';
    } else if (category === 'announcement') {
        actionLabel = 'View Announcements';
        relatedEntityType = 'announcement';
    }

    return {
        id: String(n?.id ?? n?.notificationId ?? n?.Id ?? ''),
        title: titleText,
        description: descText,
        timestamp: formatHeaderTimestamp(createdDate),
        date: isToday
            ? 'Today'
            : (isNaN(createdDate.getTime()) ? '' : createdDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })),
        createdAt,
        read: Boolean(n?.isRead ?? n?.IsRead ?? false),
        type: severity,
        category: isFollowUp ? 'logistics' : 'system',
        isToday,
        source: category === 'security' ? 'Account Security' : 'System',
        actionLabel,
        relatedEntityId: relatedEntityType === 'task' ? relatedTaskId : undefined,
        relatedEntityType,
        notificationType: typeName,
    };
}

// ── Cross-component refresh signal ──

/** Fired on window when notifications changed outside the current view (e.g. a live login alert). */
export const NOTIFY_UPDATED_EVENT = 'stars:notifications-updated';

export function dispatchNotificationsUpdated(detail?: unknown): void {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(new CustomEvent(NOTIFY_UPDATED_EVENT, { detail }));
}

/** Subscribes to NOTIFY_UPDATED_EVENT; returns the unsubscribe function. */
export function subscribeNotificationsUpdated(handler: (detail?: unknown) => void): () => void {
    if (typeof window === 'undefined') return () => { };
    const listener = (e: Event) => handler((e as CustomEvent).detail);
    window.addEventListener(NOTIFY_UPDATED_EVENT, listener);
    return () => window.removeEventListener(NOTIFY_UPDATED_EVENT, listener);
}
