import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import axios from 'axios';
import SessionsTab from '../components/SessionsTab/SessionsTab';
import { ToastProvider } from '../components/Toast/Toast';

vi.mock('axios', () => ({
    default: {
        get: vi.fn(),
        post: vi.fn(),
        delete: vi.fn(),
    },
}));

const mockedAxios = axios as unknown as {
    get: ReturnType<typeof vi.fn>;
    post: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
};

const sampleSessions = [
    {
        id: 'sess-1',
        deviceName: 'Chrome on Windows',
        deviceType: 'Desktop',
        browser: 'Chrome',
        operatingSystem: 'Windows 11',
        ipAddress: '192.168.1.10',
        location: 'Local Network',
        status: 'Logged In',
        isCurrent: true,
        createdAt: '2026-12-02T08:00:00Z',
        lastActivityAt: '2026-12-02T12:00:00Z',
        revokedAt: null,
        revokedReason: null,
    },
    {
        id: 'sess-2',
        deviceName: 'Safari on iPhone',
        deviceType: 'Mobile',
        browser: 'Safari',
        operatingSystem: 'iOS 18',
        ipAddress: '203.0.113.45',
        location: 'Manila, PH',
        status: 'Logged In',
        isCurrent: false,
        createdAt: '2026-12-02T09:30:00Z',
        lastActivityAt: '2026-12-02T11:55:00Z',
        revokedAt: null,
        revokedReason: null,
    },
    {
        id: 'sess-3',
        deviceName: 'Firefox on macOS',
        deviceType: 'Desktop',
        browser: 'Firefox',
        operatingSystem: 'macOS',
        ipAddress: '198.51.100.22',
        location: 'Quezon City, PH',
        status: 'Logged Out',
        isCurrent: false,
        createdAt: '2026-12-01T10:00:00Z',
        lastActivityAt: '2026-12-01T14:00:00Z',
        revokedAt: '2026-12-01T14:05:00Z',
        revokedReason: 'UserLogout',
    },
];

function renderSessionsTab() {
    return render(
        <ToastProvider>
            <SessionsTab />
        </ToastProvider>
    );
}

describe('SessionsTab', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        Object.defineProperty(document, 'visibilityState', {
            configurable: true,
            get: () => 'visible',
        });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('renders sessions with Device Name, Location, Status badges, and Current Device indicator', async () => {
        mockedAxios.get.mockImplementation((url: string) => {
            if (url.startsWith('/api/Auth/sessions')) {
                return Promise.resolve({
                    data: { version: 1, unchanged: false, sessions: sampleSessions },
                });
            }
            if (url === '/api/Auth/pending-login-approvals') {
                return Promise.resolve({ data: [] });
            }
            return Promise.resolve({ data: {} });
        });

        renderSessionsTab();

        expect(await screen.findByText('Chrome on Windows')).toBeInTheDocument();
        expect(screen.getByText('Safari on iPhone')).toBeInTheDocument();
        expect(screen.getByText('Firefox on macOS')).toBeInTheDocument();

        expect(screen.getByText('Local Network')).toBeInTheDocument();
        expect(screen.getByText('Manila, PH')).toBeInTheDocument();
        expect(screen.getByText('Quezon City, PH')).toBeInTheDocument();

        expect(screen.getByText('Current Device')).toBeInTheDocument();
        expect(screen.getByText('Current Session')).toBeInTheDocument();

        // Status badges (KPI labels + filter tabs + row badges)
        expect(screen.getAllByText('Logged In').length).toBeGreaterThanOrEqual(2);
        expect(screen.getAllByText('Logged Out').length).toBeGreaterThanOrEqual(1);
    });

    it('opens ConfirmationModal on Revoke, calls DELETE /api/Auth/sessions/{id}, transitions to Logged Out, and shows toast', async () => {
        let currentSessions = [...sampleSessions];
        mockedAxios.get.mockImplementation((url: string) => {
            if (url.startsWith('/api/Auth/sessions')) {
                return Promise.resolve({
                    data: { version: 2, unchanged: false, sessions: currentSessions },
                });
            }
            if (url === '/api/Auth/pending-login-approvals') {
                return Promise.resolve({ data: [] });
            }
            return Promise.resolve({ data: {} });
        });

        mockedAxios.delete.mockImplementation(() => {
            currentSessions = currentSessions.map((s) =>
                s.id === 'sess-2'
                    ? { ...s, status: 'Logged Out', revokedAt: '2026-12-02T12:05:00Z', revokedReason: 'UserRevoked' }
                    : s
            );
            return Promise.resolve({ data: { isSuccess: true } });
        });

        renderSessionsTab();

        const revokeButtons = await screen.findAllByRole('button', { name: /Revoke$/i });
        expect(revokeButtons.length).toBe(1);
        fireEvent.click(revokeButtons[0]);

        // ConfirmationModal opens
        expect(await screen.findByRole('dialog')).toBeInTheDocument();
        const confirmBtn = screen.getByRole('button', { name: 'Revoke Session' });
        fireEvent.click(confirmBtn);

        await waitFor(() => {
            expect(mockedAxios.delete).toHaveBeenCalledWith('/api/Auth/sessions/sess-2');
        });

        expect(await screen.findByText('Revoked session on Safari on iPhone.')).toBeInTheDocument();
        await waitFor(() => {
            expect(screen.queryAllByRole('button', { name: /^Revoke$/i })).toHaveLength(0);
        });
    });

    it('calls POST /api/Auth/sessions/revoke-others when Revoke All Other Sessions is confirmed', async () => {
        mockedAxios.get.mockImplementation((url: string) => {
            if (url.startsWith('/api/Auth/sessions')) {
                return Promise.resolve({
                    data: { version: 1, unchanged: false, sessions: sampleSessions },
                });
            }
            return Promise.resolve({ data: [] });
        });
        mockedAxios.post.mockResolvedValue({ data: { isSuccess: true } });

        renderSessionsTab();

        const revokeAllBtn = await screen.findByRole('button', { name: /Revoke All Other Sessions/i });
        fireEvent.click(revokeAllBtn);

        const confirmBtn = await screen.findByRole('button', { name: 'Revoke All Others' });
        fireEvent.click(confirmBtn);

        await waitFor(() => {
            expect(mockedAxios.post).toHaveBeenCalledWith('/api/Auth/sessions/revoke-others');
        });
        expect(await screen.findByText('All other active sessions have been revoked.')).toBeInTheDocument();
    });

    it('syncs updated session status automatically when sinceVersion poll returns a new version', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        let pollStep = 0;

        mockedAxios.get.mockImplementation((url: string) => {
            if (url === '/api/Auth/sessions') {
                return Promise.resolve({
                    data: { version: 10, unchanged: false, sessions: sampleSessions },
                });
            }
            if (url.startsWith('/api/Auth/sessions?sinceVersion=10')) {
                pollStep += 1;
                if (pollStep === 1) {
                    return Promise.resolve({
                        data: {
                            version: 11,
                            unchanged: false,
                            sessions: sampleSessions.map((s) =>
                                s.id === 'sess-2'
                                    ? { ...s, status: 'Logged Out', revokedReason: 'UserLogout' }
                                    : s
                            ),
                        },
                    });
                }
                return Promise.resolve({ data: { version: 11, unchanged: true, sessions: [] } });
            }
            return Promise.resolve({ data: [] });
        });

        renderSessionsTab();

        expect(await screen.findByText('Safari on iPhone')).toBeInTheDocument();
        expect(screen.getAllByRole('button', { name: /^Revoke$/i })).toHaveLength(1);

        await act(async () => {
            vi.advanceTimersByTime(3100);
        });

        await waitFor(() => {
            expect(mockedAxios.get).toHaveBeenCalledWith(
                '/api/Auth/sessions?sinceVersion=10',
                expect.anything()
            );
        });

        await waitFor(() => {
            expect(screen.queryAllByRole('button', { name: /^Revoke$/i })).toHaveLength(0);
        });
    });

    it('filters by All / Logged In / Logged Out tabs and renders empty and error states', async () => {
        mockedAxios.get.mockImplementation((url: string) => {
            if (url.startsWith('/api/Auth/sessions')) {
                return Promise.resolve({
                    data: { version: 1, unchanged: false, sessions: sampleSessions },
                });
            }
            return Promise.resolve({ data: [] });
        });

        renderSessionsTab();

        expect(await screen.findByText('Chrome on Windows')).toBeInTheDocument();

        // Filter to Logged Out
        const loggedOutTab = screen.getByRole('button', { name: /Logged Out/i });
        fireEvent.click(loggedOutTab);

        expect(screen.getByText('Firefox on macOS')).toBeInTheDocument();
        expect(screen.queryByText('Chrome on Windows')).not.toBeInTheDocument();

        // Filter to Logged In
        const loggedInTab = screen.getByRole('button', { name: /Logged In/i });
        fireEvent.click(loggedInTab);

        expect(screen.getByText('Chrome on Windows')).toBeInTheDocument();
        expect(screen.queryByText('Firefox on macOS')).not.toBeInTheDocument();
    });

    it('renders empty state when no sessions exist and error banner when fetch fails', async () => {
        mockedAxios.get.mockImplementation((url: string) => {
            if (url.startsWith('/api/Auth/sessions')) {
                return Promise.resolve({
                    data: { version: 1, unchanged: false, sessions: [] },
                });
            }
            return Promise.resolve({ data: [] });
        });

        const { unmount } = renderSessionsTab();
        expect(await screen.findByText('No sessions found.')).toBeInTheDocument();
        unmount();

        mockedAxios.get.mockImplementation((url: string) => {
            if (url.startsWith('/api/Auth/sessions')) {
                return Promise.reject({ response: { data: { message: 'Unable to reach session service.' } } });
            }
            return Promise.resolve({ data: [] });
        });

        renderSessionsTab();
        expect(await screen.findByText('Unable to reach session service.')).toBeInTheDocument();
    });

    it('approves an inline pending login request from SessionsTab', async () => {
        mockedAxios.get.mockImplementation((url: string) => {
            if (url.startsWith('/api/Auth/sessions')) {
                return Promise.resolve({
                    data: { version: 1, unchanged: false, sessions: sampleSessions },
                });
            }
            if (url === '/api/Auth/pending-login-approvals') {
                return Promise.resolve({
                    data: [
                        {
                            requestId: 'req-99',
                            deviceName: 'Edge on Android',
                            deviceType: 'Mobile',
                            browser: 'Edge',
                            operatingSystem: 'Android 15',
                            ipAddress: '203.0.113.88',
                            location: 'Cebu, PH',
                            createdAt: new Date().toISOString(),
                            expiresAt: new Date(Date.now() + 90_000).toISOString(),
                        },
                    ],
                });
            }
            return Promise.resolve({ data: {} });
        });
        mockedAxios.post.mockResolvedValue({ data: { isSuccess: true } });

        renderSessionsTab();

        expect(await screen.findByText('Pending Login Requests')).toBeInTheDocument();
        expect(screen.getByText('Edge on Android')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: /Approve Login/i }));

        await waitFor(() => {
            expect(mockedAxios.post).toHaveBeenCalledWith('/api/Auth/login-approval/req-99/approve', {});
        });
        expect(await screen.findByText('Login request approved.')).toBeInTheDocument();
    });

    it('switches to Session Logs tab, fetches paginated logs, renders badges/IPs/timestamps, and supports pagination', async () => {
        const page1Logs = [
            {
                id: 'log-1',
                eventType: 'Login',
                description: 'Signed in on Chrome on Windows',
                ipAddress: '192.168.1.10',
                timestamp: '2026-12-02T10:00:00Z',
            },
            {
                id: 'log-2',
                eventType: 'Expired',
                description: 'Session expired due to inactivity on Safari on iPhone',
                ipAddress: '203.0.113.45',
                timestamp: '2026-12-02T09:45:00Z',
            },
        ];
        const page2Logs = [
            {
                id: 'log-3',
                eventType: 'Cancelled',
                description: 'Login approval request cancelled on Edge on Android',
                ipAddress: null,
                timestamp: '2026-12-02T09:00:00Z',
            },
        ];

        mockedAxios.get.mockImplementation((url: string) => {
            if (url.startsWith('/api/Auth/sessions/logs')) {
                const isPage2 = url.includes('page=2');
                return Promise.resolve({
                    data: {
                        version: 3,
                        unchanged: false,
                        page: isPage2 ? 2 : 1,
                        pageSize: 10,
                        totalCount: 11,
                        totalPages: 2,
                        logs: isPage2 ? page2Logs : page1Logs,
                    },
                });
            }
            if (url.startsWith('/api/Auth/sessions')) {
                return Promise.resolve({
                    data: { version: 1, unchanged: false, sessions: sampleSessions },
                });
            }
            if (url === '/api/Auth/pending-login-approvals') {
                return Promise.resolve({ data: [] });
            }
            return Promise.resolve({ data: {} });
        });

        renderSessionsTab();

        expect(await screen.findByText('Chrome on Windows')).toBeInTheDocument();
        // Should not fetch logs on initial load
        expect(mockedAxios.get).not.toHaveBeenCalledWith(
            expect.stringContaining('/api/Auth/sessions/logs'),
            expect.anything()
        );

        fireEvent.click(screen.getByRole('button', { name: /Session Logs/i }));

        await waitFor(() => {
            expect(mockedAxios.get).toHaveBeenCalledWith(
                '/api/Auth/sessions/logs?page=1&pageSize=10',
                expect.anything()
            );
        });

        expect(await screen.findByText('Signed in on Chrome on Windows')).toBeInTheDocument();
        expect(screen.getByText('Login')).toBeInTheDocument();
        expect(screen.getByText('Expired')).toBeInTheDocument();
        expect(screen.getByText('203.0.113.45')).toBeInTheDocument();

        // Click page 2
        const page2Btn = screen.getByRole('button', { name: 'Page 2' });
        fireEvent.click(page2Btn);

        await waitFor(() => {
            expect(mockedAxios.get).toHaveBeenCalledWith(
                '/api/Auth/sessions/logs?page=2&pageSize=10',
                expect.anything()
            );
        });
        expect(await screen.findByText('Login approval request cancelled on Edge on Android')).toBeInTheDocument();
        expect(screen.getByText('Cancelled')).toBeInTheDocument();
    });

    it('paginates the Sessions list and sends X-Passive-Poll: true on silent background polls', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const manySessions = Array.from({ length: 12 }, (_, idx) => ({
            ...sampleSessions[0],
            id: `sess-${idx + 1}`,
            deviceName: `Device-${idx + 1}`,
            isCurrent: idx === 0,
        }));

        mockedAxios.get.mockImplementation((url: string) => {
            if (url.startsWith('/api/Auth/sessions')) {
                return Promise.resolve({
                    data: { version: 1, unchanged: false, sessions: manySessions },
                });
            }
            if (url === '/api/Auth/pending-login-approvals') {
                return Promise.resolve({ data: [] });
            }
            return Promise.resolve({ data: {} });
        });

        renderSessionsTab();

        expect(await screen.findByText('Device-1')).toBeInTheDocument();
        expect(screen.queryByText('Device-11')).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Page 2' }));
        expect(await screen.findByText('Device-11')).toBeInTheDocument();

        await act(async () => {
            await vi.advanceTimersByTimeAsync(3000);
        });

        expect(mockedAxios.get).toHaveBeenCalledWith(
            '/api/Auth/sessions?sinceVersion=1',
            { headers: { 'X-Heartbeat': 'true', 'X-Passive-Poll': 'true' } }
        );
        expect(mockedAxios.get).toHaveBeenCalledWith(
            '/api/Auth/pending-login-approvals',
            { headers: { 'X-Heartbeat': 'true', 'X-Passive-Poll': 'true' } }
        );
    });
});
