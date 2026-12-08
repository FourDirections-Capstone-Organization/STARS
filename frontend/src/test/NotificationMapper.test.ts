import { describe, it, expect, vi } from 'vitest';
import {
    NOTIF_TYPE_NAMES,
    NOTIFICATION_CATEGORIES,
    NOTIFICATION_CATEGORY_KEYS,
    NOTIFY_UPDATED_EVENT,
    dispatchNotificationsUpdated,
    getNotificationCategory,
    mapApiNotificationToHeaderItem,
    normalizeNotificationType,
    subscribeNotificationsUpdated,
} from '../components/NotificationsTab/notificationMapper';

describe('notification taxonomy (shared with backend NotificationCategoryMapper)', () => {
    it('knows every backend NotificationType value 0..11, including Announcement and SecurityAlert', () => {
        expect(Object.keys(NOTIF_TYPE_NAMES)).toHaveLength(12);
        expect(NOTIF_TYPE_NAMES[4]).toBe('PushBack');
        expect(NOTIF_TYPE_NAMES[10]).toBe('Announcement');
        expect(NOTIF_TYPE_NAMES[11]).toBe('SecurityAlert');
    });

    it('has the eight canonical categories in sidebar order with the agreed labels', () => {
        expect([...NOTIFICATION_CATEGORY_KEYS]).toEqual([
            'security', 'overdue', 'deadline', 'review', 'assigned', 'update', 'completed', 'announcement',
        ]);
        expect(NOTIFICATION_CATEGORY_KEYS.map(k => NOTIFICATION_CATEGORIES[k].label)).toEqual([
            'Security & Logins', 'Overdue Tasks', 'Deadline Warnings', 'Rework & Push Backs',
            'Task Assignments', 'Task Updates', 'Task Completions', 'Announcements',
        ]);
        expect(NOTIFICATION_CATEGORY_KEYS.map(k => NOTIFICATION_CATEGORIES[k].badgeLabel)).toEqual([
            'Security Alert', 'Task Overdue', 'Deadline Warning', 'Rework / Push Back',
            'Task Assignment', 'Task Update', 'Completed', 'Announcement',
        ]);
    });

    it('assigns every NotificationType to exactly one category (no ghost category, no orphan type)', () => {
        const owners = new Map<string, string[]>();
        NOTIFICATION_CATEGORY_KEYS.forEach(key =>
            NOTIFICATION_CATEGORIES[key].types.forEach(t => owners.set(t, [...(owners.get(t) ?? []), key])));

        Object.values(NOTIF_TYPE_NAMES).forEach(name => {
            expect(owners.get(name), `${name} must belong to one category`).toHaveLength(1);
        });
        NOTIFICATION_CATEGORY_KEYS.forEach(key => expect(NOTIFICATION_CATEGORIES[key].types.length).toBeGreaterThan(0));
    });

    it('groups the multi-type categories exactly like the backend', () => {
        expect(NOTIFICATION_CATEGORIES.assigned.types).toEqual(['TaskAssigned', 'TemplateTaskUnassigned']);
        expect(NOTIFICATION_CATEGORIES.update.types).toEqual(['TaskUpdated', 'TaskCancelled', 'TaskResumed', 'TaskOnHold']);
    });
});

describe('normalizeNotificationType', () => {
    it('accepts numbers, numeric strings and names in any casing', () => {
        expect(normalizeNotificationType(11)).toBe('SecurityAlert');
        expect(normalizeNotificationType('4')).toBe('PushBack');
        expect(normalizeNotificationType('pushback')).toBe('PushBack');
        expect(normalizeNotificationType('  DeadlineWarning ')).toBe('DeadlineWarning');
    });

    it('falls back safely for unknown or missing values', () => {
        expect(normalizeNotificationType(99)).toBe('Unknown');
        expect(normalizeNotificationType(undefined)).toBe('Unknown');
        expect(normalizeNotificationType('')).toBe('Unknown');
        expect(normalizeNotificationType('SomethingNew')).toBe('SomethingNew');
    });
});

describe('getNotificationCategory', () => {
    it.each([
        ['SecurityAlert', 'security'],
        ['TaskOverdue', 'overdue'],
        ['DeadlineWarning', 'deadline'],
        ['PushBack', 'review'],
        ['TaskAssigned', 'assigned'],
        ['TemplateTaskUnassigned', 'assigned'],
        ['TaskUpdated', 'update'],
        ['TaskCancelled', 'update'],
        ['TaskResumed', 'update'],
        ['TaskOnHold', 'update'],
        ['TaskCompleted', 'completed'],
        ['Announcement', 'announcement'],
    ])('%s -> %s', (type, category) => {
        expect(getNotificationCategory(type, 'Any title', 'task-1')).toBe(category);
    });

    it('keeps real backend types intact (the old lossy info/alert remap is gone)', () => {
        expect(getNotificationCategory('TaskAssigned', 'New task', 'task-1')).toBe('assigned');
        expect(getNotificationCategory('DeadlineWarning', 'Due soon', 'task-1')).toBe('deadline');
        expect(getNotificationCategory('TemplateTaskUnassigned', 'Template', null)).toBe('assigned');
    });

    it('classifies legacy rework and announcement rows by title (EC-6)', () => {
        expect(getNotificationCategory('TaskUpdated', 'Task Returned for Rework', 'task-1')).toBe('review');
        expect(getNotificationCategory('TaskAssigned', 'Announcement: Holiday', null)).toBe('announcement');
        expect(getNotificationCategory('TaskAssigned', '[URGENT] Outage', null)).toBe('announcement');
        expect(getNotificationCategory('TaskAssigned', '[IMPORTANT] Policy', undefined)).toBe('announcement');
        // A real assignment is never an announcement
        expect(getNotificationCategory('TaskAssigned', 'Announcement: Holiday', 'task-1')).toBe('assigned');
        expect(getNotificationCategory('TaskUpdated', 'Task Updated', 'task-1')).toBe('update');
    });

    it('falls back to "update" for unknown types', () => {
        expect(getNotificationCategory('Mystery')).toBe('update');
        expect(getNotificationCategory(undefined)).toBe('update');
    });
});

describe('mapApiNotificationToHeaderItem', () => {
    const base = { id: 'n-1', title: 'Title', message: 'Message', isRead: false, createdAt: new Date().toISOString() };

    it('maps a SecurityAlert to a "Review Sessions" item that opens the Sessions tab', () => {
        const item = mapApiNotificationToHeaderItem({ ...base, type: 11, title: 'New sign-in to your account' });

        expect(item.notificationType).toBe('SecurityAlert');
        expect(item.type).toBe('alert');
        expect(item.source).toBe('Account Security');
        expect(item.actionLabel).toBe('Review Sessions');
        expect(item.relatedEntityType).toBe('session');
        expect(item.relatedEntityId).toBeUndefined();
        expect(item.read).toBe(false);
        expect(item.isToday).toBe(true);
        expect(item.date).toBe('Today');
    });

    it('does not flatten real types: TaskAssigned stays TaskAssigned, DeadlineWarning stays DeadlineWarning', () => {
        const assigned = mapApiNotificationToHeaderItem({ ...base, type: 'TaskAssigned', relatedTaskId: 'task-1' });
        const deadline = mapApiNotificationToHeaderItem({ ...base, type: 3, relatedTaskId: 'task-2' });

        expect(assigned.notificationType).toBe('TaskAssigned');
        expect(assigned.type).toBe('info');
        expect(assigned.relatedEntityType).toBe('task');
        expect(assigned.relatedEntityId).toBe('task-1');
        expect(assigned.actionLabel).toBe('View Task');
        expect(deadline.notificationType).toBe('DeadlineWarning');
        expect(deadline.type).toBe('alert');
    });

    it('maps PushBack to an alert and Announcement to the system tone with an announcements action', () => {
        const pushBack = mapApiNotificationToHeaderItem({ ...base, type: 4, relatedTaskId: 'task-1' });
        const announcement = mapApiNotificationToHeaderItem({ ...base, type: 10 });

        expect(pushBack.notificationType).toBe('PushBack');
        expect(pushBack.type).toBe('alert');
        expect(announcement.notificationType).toBe('Announcement');
        expect(announcement.type).toBe('system');
        expect(announcement.actionLabel).toBe('View Announcements');
        expect(announcement.relatedEntityType).toBe('announcement');
    });

    it('maps completions to success and cancellations to the system tone', () => {
        expect(mapApiNotificationToHeaderItem({ ...base, type: 8, relatedTaskId: 't' }).type).toBe('success');
        expect(mapApiNotificationToHeaderItem({ ...base, type: 5, relatedTaskId: 't' }).type).toBe('system');
    });

    it('marks follow-ups as logistics alerts with a follow-up action', () => {
        const item = mapApiNotificationToHeaderItem({ ...base, type: 'TaskAssigned', title: 'Follow-up: Invoice 12', relatedTaskId: 't-9' });

        expect(item.type).toBe('alert');
        expect(item.category).toBe('logistics');
        expect(item.actionLabel).toBe('View Follow-up');
    });

    it('reads PascalCase fields and survives empty or malformed rows', () => {
        const pascal = mapApiNotificationToHeaderItem({ Id: 'p-1', Type: 11, Title: 'T', Message: 'M', IsRead: true, CreatedAt: base.createdAt });
        expect(pascal.id).toBe('p-1');
        expect(pascal.read).toBe(true);
        expect(pascal.notificationType).toBe('SecurityAlert');

        const empty = mapApiNotificationToHeaderItem({});
        expect(empty.title).toBe('Notification');
        expect(empty.timestamp).toBe('');
        expect(empty.date).toBe('');
        expect(empty.notificationType).toBe('Unknown');

        expect(() => mapApiNotificationToHeaderItem(null)).not.toThrow();
    });

    it('uses the message as title when the row has no title and keeps the description empty', () => {
        const item = mapApiNotificationToHeaderItem({ id: 'x', message: 'Only a message', type: 1, createdAt: base.createdAt });
        expect(item.title).toBe('Only a message');
        expect(item.description).toBe('');
    });
});

describe('notifications-updated signal', () => {
    it('delivers the detail to subscribers and stops after unsubscribing', () => {
        const handler = vi.fn();
        const unsubscribe = subscribeNotificationsUpdated(handler);

        dispatchNotificationsUpdated({ source: 'login-alert' });
        expect(handler).toHaveBeenCalledTimes(1);
        expect(handler).toHaveBeenCalledWith({ source: 'login-alert' });

        unsubscribe();
        dispatchNotificationsUpdated({ source: 'login-alert' });
        expect(handler).toHaveBeenCalledTimes(1);
    });

    it('uses the documented window event name', () => {
        expect(NOTIFY_UPDATED_EVENT).toBe('stars:notifications-updated');
        const listener = vi.fn();
        window.addEventListener('stars:notifications-updated', listener);
        dispatchNotificationsUpdated();
        window.removeEventListener('stars:notifications-updated', listener);
        expect(listener).toHaveBeenCalledTimes(1);
    });
});
