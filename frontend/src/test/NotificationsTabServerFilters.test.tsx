import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import api from '../api';
import NotificationsTab from '../components/NotificationsTab/NotificationsTab';
import {
    NOTIFICATION_CATEGORY_KEYS,
    NOTIFY_UPDATED_EVENT,
} from '../components/NotificationsTab/notificationMapper';

vi.mock('../api', () => ({
    default: {
        get: vi.fn(),
        patch: vi.fn(),
    },
}));

vi.mock('../components/ClientManagement/ClientDetailModal', () => ({ default: () => null }));

const mockedApi = api as unknown as {
    get: ReturnType<typeof vi.fn>;
    patch: ReturnType<typeof vi.fn>;
};

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const makeItem = (n: number, overrides: Record<string, unknown> = {}) => ({
    id: uuid(n),
    type: 'TaskUpdated',
    title: `Notification ${n}`,
    message: `Message ${n}`,
    relatedTaskId: null,
    isRead: false,
    createdAt: new Date().toISOString(),
    ...overrides,
});

const SUMMARY = {
    totalCount: 57,
    unreadCount: 40,
    readCount: 17,
    categoryCounts: {
        all: 57, security: 4, overdue: 6, deadline: 9, review: 5, assigned: 11, update: 13, completed: 7, announcement: 2,
    },
};

const feed = (items: unknown[], extra: Record<string, unknown> = {}) => ({
    data: {
        isSuccess: true,
        data: {
            items,
            totalCount: items.length,
            totalPages: 1,
            pageNumber: 1,
            pageSize: 10,
            summary: SUMMARY,
            ...extra,
        },
    },
});

const notificationCalls = () =>
    mockedApi.get.mock.calls.filter(([url]) => url === '/api/Notification');

const lastParams = () => {
    const calls = notificationCalls();
    return calls[calls.length - 1][1] as Record<string, unknown>;
};

/** The All / Unread / Read tabs above the feed (not the sidebar's `All Notifications`). */
const statusTab = (label: 'All' | 'Unread' | 'Read') =>
    Array.from(document.querySelectorAll<HTMLButtonElement>('.notif-status-tab'))
        .find(b => b.querySelector('span:not(.notif-dot):not(.notif-status-count)')?.textContent === label)!;

const renderTab = async (props: Record<string, unknown> = {}) => {
    const utils = render(<NotificationsTab {...props} />);
    await waitFor(() => expect(notificationCalls().length).toBeGreaterThan(0));
    await waitFor(() => expect(screen.queryByText('Loading notifications…')).not.toBeInTheDocument());
    return utils;
};

beforeEach(() => {
    mockedApi.get.mockReset();
    mockedApi.patch.mockReset();
    mockedApi.get.mockResolvedValue(feed([makeItem(1)]));
    mockedApi.patch.mockResolvedValue({ data: { isSuccess: true } });
});

afterEach(() => {
    vi.useRealTimers();
});

describe('NotificationsTab — one server-side request', () => {
    it('loads the first page with a single GET /api/Notification and no other notification endpoint', async () => {
        await renderTab();

        expect(mockedApi.get).toHaveBeenCalledTimes(1);
        const [url, params] = mockedApi.get.mock.calls[0];
        expect(url).toBe('/api/Notification');
        expect(params).toEqual({ pageNumber: 1, pageSize: 10, includeCounts: true });
        expect(mockedApi.get.mock.calls.some(([u]) => String(u).includes('unread-count'))).toBe(false);
    });

    it('renders the nine sidebar filters with database-wide counts from summary.categoryCounts', async () => {
        await renderTab();

        const expected: Record<string, [string, number]> = {
            all: ['All Notifications', 57],
            security: ['Security & Logins', 4],
            overdue: ['Overdue Tasks', 6],
            deadline: ['Deadline Warnings', 9],
            review: ['Rework & Push Backs', 5],
            assigned: ['Task Assignments', 11],
            update: ['Task Updates', 13],
            completed: ['Task Completions', 7],
            announcement: ['Announcements', 2],
        };

        expect(screen.getAllByTestId(/^notif-filter-/)).toHaveLength(9);
        Object.entries(expected).forEach(([key, [label, count]]) => {
            const button = screen.getByTestId(`notif-filter-${key}`);
            expect(within(button).getByText(label)).toBeInTheDocument();
            expect(within(button).getByText(String(count))).toBeInTheDocument();
        });
    });

    it('shows the server unread total once — never the page rows plus extras (no double counting)', async () => {
        mockedApi.get.mockResolvedValue(feed([makeItem(1), makeItem(2), makeItem(3)]));
        await renderTab();

        expect(screen.getByTestId('notif-unread-count')).toHaveTextContent('40');
        expect(screen.getByText('Showing', { exact: false })).toHaveTextContent('3');
    });

    it('falls back to page-based numbers when an older server sends no summary', async () => {
        mockedApi.get.mockResolvedValue(feed([makeItem(1), makeItem(2, { isRead: true })], { summary: null, totalCount: 2 }));
        await renderTab();

        expect(screen.getByTestId('notif-unread-count')).toHaveTextContent('1');
        expect(within(screen.getByTestId('notif-filter-all')).getByText('2')).toBeInTheDocument();
    });
});

describe('NotificationsTab — filters are sent to the server', () => {
    it.each(NOTIFICATION_CATEGORY_KEYS.map(k => [k]))('selecting "%s" requests category=%s from page 1', async (key) => {
        await renderTab();

        fireEvent.click(screen.getByTestId(`notif-filter-${key}`));

        await waitFor(() => expect(lastParams().category).toBe(key));
        expect(lastParams()).toMatchObject({ pageNumber: 1, pageSize: 10, includeCounts: true });
        expect(screen.getByTestId(`notif-filter-${key}`)).toHaveAttribute('aria-pressed', 'true');
    });

    it('"All Notifications" sends no category', async () => {
        await renderTab();
        fireEvent.click(screen.getByTestId('notif-filter-deadline'));
        await waitFor(() => expect(lastParams().category).toBe('deadline'));

        fireEvent.click(screen.getByTestId('notif-filter-all'));

        await waitFor(() => expect(lastParams()).not.toHaveProperty('category'));
    });

    // EC-1: the match is on a later page of the unfiltered feed
    it('shows a match that lives on a later page of the unfiltered feed as soon as its category is selected', async () => {
        mockedApi.get.mockImplementation(async (_url: string, params: Record<string, unknown>) => {
            if (params.category === 'deadline') {
                return feed([makeItem(50, { type: 'DeadlineWarning', title: 'Deadline in 2 days' })], { totalCount: 9 });
            }
            return feed(Array.from({ length: 10 }, (_, i) => makeItem(i + 1)), { totalCount: 57, totalPages: 6 });
        });
        await renderTab();
        expect(screen.queryByText('Deadline in 2 days')).not.toBeInTheDocument();

        fireEvent.click(screen.getByTestId('notif-filter-deadline'));

        expect(await screen.findByText('Deadline in 2 days')).toBeInTheDocument();
        expect(screen.getByText('Showing', { exact: false })).toHaveTextContent('9');
    });

    it('sends isRead=false for Unread and isRead=true for Read, and nothing for All', async () => {
        await renderTab();

        fireEvent.click(statusTab('Unread'));
        await waitFor(() => expect(lastParams().isRead).toBe(false));

        fireEvent.click(statusTab('Read'));
        await waitFor(() => expect(lastParams().isRead).toBe(true));

        fireEvent.click(statusTab('All'));
        await waitFor(() => expect(lastParams()).not.toHaveProperty('isRead'));
    });

    it.each([
        ['Last 24 Hours', 24 * 60 * 60 * 1000],
        ['Last 7 Days', 7 * 24 * 60 * 60 * 1000],
        ['Last 30 Days', 30 * 24 * 60 * 60 * 1000],
    ])('"%s" sends dateFrom as an ISO instant that far back', async (label, windowMs) => {
        await renderTab();
        const select = screen.getByLabelText('Filter by Date') as HTMLSelectElement;
        const option = Array.from(select.options).find(o => o.text === label)!;

        const before = Date.now();
        fireEvent.change(select, { target: { value: option.value } });

        await waitFor(() => expect(lastParams()).toHaveProperty('dateFrom'));
        const from = new Date(String(lastParams().dateFrom)).getTime();
        expect(from).toBeGreaterThanOrEqual(before - windowMs - 2000);
        expect(from).toBeLessThanOrEqual(Date.now() - windowMs + 2000);
    });

    it('debounces search by 300 ms and sends the trimmed term once', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        await renderTab();
        const callsBefore = notificationCalls().length;

        const input = screen.getByLabelText('Search notifications');
        fireEvent.change(input, { target: { value: ' inv' } });
        fireEvent.change(input, { target: { value: ' invoice ' } });

        await act(async () => { vi.advanceTimersByTime(250); });
        expect(notificationCalls().length).toBe(callsBefore);

        await act(async () => { vi.advanceTimersByTime(100); });
        await waitFor(() => expect(notificationCalls().length).toBe(callsBefore + 1));
        expect(lastParams().search).toBe('invoice');
        expect(lastParams().pageNumber).toBe(1);
    });

    it('combines category, read state, date and search in one request', async () => {
        await renderTab();

        fireEvent.click(screen.getByTestId('notif-filter-security'));
        fireEvent.click(statusTab('Unread'));
        fireEvent.change(screen.getByLabelText('Filter by Date'), { target: { value: '7d' } });

        await waitFor(() => {
            const p = lastParams();
            expect(p.category).toBe('security');
            expect(p.isRead).toBe(false);
            expect(p).toHaveProperty('dateFrom');
        });
    });

    it('returns to page 1 when a filter changes while on a later page', async () => {
        mockedApi.get.mockImplementation(async (_url: string, params: Record<string, unknown>) =>
            feed([makeItem(Number(params.pageNumber) * 10)], { totalCount: 30, totalPages: 3, pageNumber: params.pageNumber }));
        await renderTab();

        fireEvent.click(screen.getByRole('button', { name: '2' }));
        await waitFor(() => expect(lastParams().pageNumber).toBe(2));

        fireEvent.click(screen.getByTestId('notif-filter-update'));
        await waitFor(() => expect(lastParams()).toMatchObject({ category: 'update', pageNumber: 1 }));
    });

    it('"Clear All" drops every filter', async () => {
        await renderTab();
        fireEvent.click(screen.getByTestId('notif-filter-review'));
        fireEvent.click(statusTab('Unread'));
        await waitFor(() => expect(lastParams().category).toBe('review'));

        fireEvent.click(screen.getByRole('button', { name: 'Clear All' }));

        await waitFor(() => {
            expect(lastParams()).not.toHaveProperty('category');
            expect(lastParams()).not.toHaveProperty('isRead');
        });
    });

    it('keeps the newest response when filters change faster than responses arrive', async () => {
        let resolveSlow!: (v: unknown) => void;
        mockedApi.get.mockImplementationOnce(async () => feed([makeItem(1)]));
        await renderTab();

        mockedApi.get.mockImplementationOnce(() => new Promise(r => { resolveSlow = r; }));
        mockedApi.get.mockImplementationOnce(async () => feed([makeItem(2, { title: 'Newest answer' })]));

        fireEvent.click(screen.getByTestId('notif-filter-security'));
        fireEvent.click(screen.getByTestId('notif-filter-overdue'));
        expect(await screen.findByText('Newest answer')).toBeInTheDocument();

        await act(async () => { resolveSlow(feed([makeItem(3, { title: 'Stale answer' })])); });

        expect(screen.queryByText('Stale answer')).not.toBeInTheDocument();
        expect(screen.getByText('Newest answer')).toBeInTheDocument();
    });
});

describe('NotificationsTab — cards keep their real type', () => {
    it.each([
        ['SecurityAlert', 'Security Alert', 'security'],
        ['TaskOverdue', 'Task Overdue', 'overdue'],
        ['DeadlineWarning', 'Deadline Warning', 'deadline'],
        ['PushBack', 'Rework / Push Back', 'review'],
        ['TaskAssigned', 'Task Assignment', 'assigned'],
        ['TemplateTaskUnassigned', 'Task Assignment', 'assigned'],
        ['TaskUpdated', 'Task Update', 'update'],
        ['TaskCancelled', 'Task Update', 'update'],
        ['TaskCompleted', 'Completed', 'completed'],
        ['Announcement', 'Announcement', 'announcement'],
    ])('a %s row is badged "%s" (%s)', async (type, badge, category) => {
        mockedApi.get.mockResolvedValue(feed([makeItem(1, { type, relatedTaskId: type === 'SecurityAlert' || type === 'Announcement' ? null : uuid(900) })]));
        await renderTab({ onViewTask: vi.fn(), onViewSessions: vi.fn() });

        const row = document.querySelector('.notif-row') as HTMLElement;
        expect(row.dataset.category).toBe(category);
        expect(within(row).getByText(badge)).toBeInTheDocument();
    });

    it('understands numeric enum values from the API (PushBack = 4, SecurityAlert = 11)', async () => {
        mockedApi.get.mockResolvedValue(feed([
            makeItem(1, { type: 4, relatedTaskId: uuid(900) }),
            makeItem(2, { type: 11 }),
        ]));
        await renderTab({ onViewSessions: vi.fn() });

        expect(screen.getByText('Rework / Push Back')).toBeInTheDocument();
        expect(screen.getByText('Security Alert')).toBeInTheDocument();
    });

    it('classifies legacy rework and announcement rows into their new categories (EC-6)', async () => {
        mockedApi.get.mockResolvedValue(feed([
            makeItem(1, { type: 'TaskUpdated', title: 'Task Returned for Rework', relatedTaskId: uuid(900) }),
            makeItem(2, { type: 'TaskAssigned', title: 'Announcement: Holiday', relatedTaskId: null }),
        ]));
        await renderTab();

        expect(screen.getByText('Rework / Push Back')).toBeInTheDocument();
        expect(screen.getByText('Announcement')).toBeInTheDocument();
    });

    it('groups the page by category when "Group" is turned on', async () => {
        mockedApi.get.mockResolvedValue(feed([
            makeItem(1, { type: 'SecurityAlert' }),
            makeItem(2, { type: 'PushBack', relatedTaskId: uuid(900) }),
            makeItem(3, { type: 'Announcement' }),
        ]));
        await renderTab({ onViewSessions: vi.fn() });

        fireEvent.click(screen.getByTitle('Group notifications by category'));

        const headers = Array.from(document.querySelectorAll('.notif-category-title')).map(e => e.textContent);
        expect(headers).toEqual(['Security & Logins', 'Rework & Push Backs', 'Announcements']);
    });
});

describe('NotificationsTab — Security & Logins "Review Sessions"', () => {
    it('shows a Review Sessions shortcut on a SecurityAlert card that opens the Sessions tab', async () => {
        const onViewSessions = vi.fn();
        mockedApi.get.mockResolvedValue(feed([makeItem(1, { type: 'SecurityAlert', title: 'New sign-in to your account' })]));
        await renderTab({ onViewSessions });

        fireEvent.click(screen.getByTestId('notification-review-sessions-btn'));

        expect(onViewSessions).toHaveBeenCalledTimes(1);
        await waitFor(() => expect(mockedApi.patch).toHaveBeenCalledWith(`/api/Notification/${uuid(1)}/read`));
    });

    it('clicking anywhere on the SecurityAlert card also opens Sessions and marks it read', async () => {
        const onViewSessions = vi.fn();
        const onViewTask = vi.fn();
        mockedApi.get.mockResolvedValue(feed([makeItem(1, { type: 'SecurityAlert' })]));
        await renderTab({ onViewSessions, onViewTask });

        fireEvent.click(document.querySelector('.notif-row') as HTMLElement);

        expect(onViewSessions).toHaveBeenCalledTimes(1);
        expect(onViewTask).not.toHaveBeenCalled();
        await waitFor(() => expect(mockedApi.patch).toHaveBeenCalledWith(`/api/Notification/${uuid(1)}/read`));
    });

    it('does not offer Review Sessions on other notifications or when no handler is wired', async () => {
        mockedApi.get.mockResolvedValue(feed([makeItem(1, { type: 'TaskUpdated', relatedTaskId: uuid(900) })]));
        await renderTab({ onViewSessions: vi.fn(), onViewTask: vi.fn() });
        expect(screen.queryByTestId('notification-review-sessions-btn')).not.toBeInTheDocument();
        expect(screen.getByTestId('notification-view-task-btn')).toBeInTheDocument();
    });

    it('hides the shortcut for a SecurityAlert when onViewSessions is not provided', async () => {
        mockedApi.get.mockResolvedValue(feed([makeItem(1, { type: 'SecurityAlert' })]));
        await renderTab();

        expect(screen.getByText('Security Alert')).toBeInTheDocument();
        expect(screen.queryByTestId('notification-review-sessions-btn')).not.toBeInTheDocument();
    });

    it('opens the linked task for task notifications', async () => {
        const onViewTask = vi.fn();
        mockedApi.get.mockResolvedValue(feed([makeItem(1, { type: 'PushBack', relatedTaskId: uuid(900), isRead: true })]));
        await renderTab({ onViewTask });

        fireEvent.click(screen.getByTestId('notification-view-task-btn'));

        expect(onViewTask).toHaveBeenCalledWith(uuid(900));
    });
});

describe('NotificationsTab — live refresh and actions', () => {
    it('refetches in place when a live login alert announces new notifications', async () => {
        await renderTab();
        const before = notificationCalls().length;

        act(() => {
            window.dispatchEvent(new CustomEvent(NOTIFY_UPDATED_EVENT, { detail: { source: 'login-alert' } }));
        });

        await waitFor(() => expect(notificationCalls().length).toBe(before + 1));
        expect(lastParams()).toMatchObject({ pageNumber: 1, includeCounts: true });
    });

    it('ignores the refresh events it dispatches itself', async () => {
        await renderTab();
        const before = notificationCalls().length;

        act(() => {
            window.dispatchEvent(new CustomEvent(NOTIFY_UPDATED_EVENT, { detail: { source: 'notifications-tab' } }));
        });
        await act(async () => { await Promise.resolve(); });

        expect(notificationCalls().length).toBe(before);
    });

    it('refreshes the current page, keeping the active filter, on a live alert', async () => {
        await renderTab();
        fireEvent.click(screen.getByTestId('notif-filter-security'));
        await waitFor(() => expect(lastParams().category).toBe('security'));

        act(() => { window.dispatchEvent(new CustomEvent(NOTIFY_UPDATED_EVENT, { detail: { source: 'login-alert' } })); });

        await waitFor(() => expect(notificationCalls().length).toBe(3));
        expect(lastParams().category).toBe('security');
    });

    it('stops listening once unmounted', async () => {
        const { unmount } = await renderTab();
        unmount();
        const before = notificationCalls().length;

        act(() => { window.dispatchEvent(new CustomEvent(NOTIFY_UPDATED_EVENT, { detail: { source: 'login-alert' } })); });

        expect(notificationCalls().length).toBe(before);
    });

    it('"Mark All as Read" calls read-all once, tells the header, and reloads', async () => {
        const heard = vi.fn();
        window.addEventListener(NOTIFY_UPDATED_EVENT, heard);
        await renderTab();

        fireEvent.click(screen.getByTitle('Mark all notifications as read'));

        await waitFor(() => expect(mockedApi.patch).toHaveBeenCalledWith('/api/Notification/read-all'));
        await waitFor(() => expect(heard).toHaveBeenCalled());
        expect((heard.mock.calls[0][0] as CustomEvent).detail).toEqual({ source: 'notifications-tab' });
        await waitFor(() => expect(notificationCalls().length).toBe(2));
        window.removeEventListener(NOTIFY_UPDATED_EVENT, heard);
    });

    it('shows a failure message — not an empty inbox — when the request fails', async () => {
        mockedApi.get.mockRejectedValue(new Error('Network Error'));
        render(<NotificationsTab />);

        expect(await screen.findByText('Notifications could not be loaded. Try refreshing.')).toBeInTheDocument();
    });

    it('explains an empty filtered result differently from an empty inbox', async () => {
        mockedApi.get.mockResolvedValue(feed([], { totalCount: 0, summary: { ...SUMMARY, totalCount: 0, unreadCount: 0, readCount: 0 } }));
        await renderTab();
        expect(screen.getByText('You have no notifications at this time.')).toBeInTheDocument();

        fireEvent.click(screen.getByTestId('notif-filter-security'));
        expect(await screen.findByText('No notifications match your filters or search.')).toBeInTheDocument();
    });
});
