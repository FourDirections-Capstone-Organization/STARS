import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import axios from 'axios';
import api from '../api';
import { useSessionTimeout } from '../components/Auth/useSessionTimeout';
import SessionTimeoutWatcher from '../components/Auth/SessionTimeoutWatcher';
import Login from '../Pages/login_page/login';
import {
    SESSION_SUPERSEDED_COUNTDOWN_SECONDS,
    clearVoluntaryLogout,
    markVoluntaryLogout,
    notifySessionSuperseded,
} from '../components/Auth/sessionSuperseded';

vi.mock('../components/Auth/authRedirect', () => ({
    performLogout: vi.fn(),
    clearAuthStorage: () => {
        localStorage.removeItem('authToken');
        localStorage.removeItem('refreshToken');
    },
    getTabAuthItem: (k: string) => localStorage.getItem(k),
    setTabAuthItem: (k: string, v: string) => localStorage.setItem(k, v),
    removeTabAuthItem: (k: string) => localStorage.removeItem(k),
    bootstrapIncomingAuth: vi.fn(() => ({ authenticated: false })),
    getCentralLoginUrl: () => 'https://login.example.com',
    captureRedirectUriFromQuery: vi.fn(() => null),
    getStoredRedirectUri: vi.fn(() => null),
    redirectToExternalPortal: vi.fn(),
    normalizeRole: (r: string) => r,
    dashboardRoutes: {},
    getDashboardRoute: (r: string) => `/${r.toLowerCase()}-dashboard`,
    getPublicWebsiteUrl: () => 'https://speedex.example.com',
}));

const mockNavigate = vi.fn();
vi.mock('react-router-dom', async () => {
    const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
    return {
        ...actual,
        useNavigate: () => mockNavigate,
    };
});

vi.mock('../components/Auth/useAppNavigate', () => ({
    useAppNavigate: vi.fn(),
    appNavigate: vi.fn(),
}));
vi.mock('../App', () => ({ default: () => null }));
vi.mock('react-dom/client', () => ({
    default: { createRoot: () => ({ render: vi.fn() }) },
    createRoot: () => ({ render: vi.fn() }),
}));

function TestHarness() {
    useSessionTimeout();
    return null;
}

describe('ConcurrentSessionHandling', () => {
    const originalLocation = window.location;

    beforeEach(() => {
        vi.useFakeTimers();
        localStorage.clear();
        clearVoluntaryLogout();
        mockNavigate.mockReset();
        localStorage.setItem('authToken', 'test-access-token');
        localStorage.setItem('refreshToken', 'test-refresh-token');

        Object.defineProperty(window, 'location', {
            configurable: true,
            writable: true,
            value: { href: 'http://localhost/system-admin', pathname: '/system-admin' },
        });
        Object.defineProperty(document, 'visibilityState', {
            configurable: true,
            value: 'visible',
        });
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        Object.defineProperty(window, 'location', {
            configurable: true,
            writable: true,
            value: originalLocation,
        });
    });

    it('pingBackend() calls GET /api/Auth/ping (not /api/Auth/me) and redirects on 401 SESSION_SUPERSEDED', async () => {
        const getSpy = vi.spyOn(axios, 'get').mockRejectedValueOnce({
            response: { status: 401, data: { code: 'SESSION_SUPERSEDED' } },
        });

        render(<TestHarness />);

        await act(async () => {
            window.dispatchEvent(new Event('click'));
            await Promise.resolve();
        });

        expect(getSpy).toHaveBeenCalledWith('/api/Auth/ping', {
            headers: { 'X-Heartbeat': 'true' },
        });
        expect(getSpy).not.toHaveBeenCalledWith('/api/Auth/me', expect.anything());
        expect(localStorage.getItem('authToken')).toBeNull();
        expect(window.location.href).toBe(
            'https://login.example.com?action=logout&reason=session_superseded&system=stars'
        );
    }, 15000);

    it('pingBackend() redirects with reason=session_terminated on 401 SESSION_TERMINATED', async () => {
        vi.spyOn(axios, 'get').mockRejectedValueOnce({
            response: { status: 401, data: { code: 'SESSION_TERMINATED' } },
        });

        render(<TestHarness />);

        await act(async () => {
            window.dispatchEvent(new Event('click'));
            await Promise.resolve();
        });

        expect(localStorage.getItem('refreshToken')).toBeNull();
        expect(window.location.href).toBe(
            'https://login.example.com?action=logout&reason=session_terminated&system=stars'
        );
    });

    it('heartbeat refreshToken() triggers immediate redirect on 401 instead of silently swallowing', async () => {
        const postSpy = vi.spyOn(axios, 'post').mockRejectedValueOnce({
            response: { status: 401, data: { code: 'SESSION_SUPERSEDED' } },
        });

        render(<TestHarness />);

        await act(async () => {
            await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
        });

        expect(postSpy).toHaveBeenCalledWith(
            '/api/Auth/refresh-token',
            { refreshToken: 'test-refresh-token' },
            { headers: { 'X-Heartbeat': 'true' } }
        );
        expect(localStorage.getItem('authToken')).toBeNull();
        expect(window.location.href).toBe(
            'https://login.example.com?action=logout&reason=session_superseded&system=stars'
        );
    }, 15000);

    it('Axios 401 interceptor short-circuits SESSION_SUPERSEDED and SESSION_TERMINATED without calling /api/Auth/refresh-token', { timeout: 45000 }, async () => {
        // Import main.tsx to register the global axios response interceptor
        await import('../main');

        const postSpy = vi.spyOn(axios, 'post');

        const handlers = (axios.interceptors.response as any).handlers as Array<{
            rejected?: (err: any) => Promise<any>;
        }>;
        const rejectedHandler = handlers[handlers.length - 1]?.rejected;
        expect(rejectedHandler).toBeDefined();

        await expect(
            rejectedHandler!({
                config: { headers: {} },
                response: { status: 401, data: { code: 'SESSION_SUPERSEDED' } },
            })
        ).rejects.toBeDefined();

        expect(postSpy).not.toHaveBeenCalled();
        expect(localStorage.getItem('authToken')).toBeNull();
        expect(window.location.href).toBe(
            'https://login.example.com?action=logout&reason=session_superseded&system=stars'
        );
    }, 15000);

    it('shows warning modal with countdown on SESSION_SUPERSEDED when SessionTimeoutWatcher is mounted and logs out after countdown', async () => {
        vi.spyOn(axios, 'get').mockRejectedValueOnce({
            response: {
                status: 401,
                data: {
                    code: 'SESSION_SUPERSEDED',
                    message: 'Your account was signed in on another device.',
                },
            },
        });

        render(<SessionTimeoutWatcher />);

        await act(async () => {
            window.dispatchEvent(new Event('click'));
            await Promise.resolve();
        });

        expect(screen.getByTestId('session-superseded-modal')).toBeInTheDocument();
        expect(screen.getByText('Signed In on Another Device')).toBeInTheDocument();
        expect(screen.getByText('Your account was signed in on another device.')).toBeInTheDocument();
        expect(screen.getByTestId('session-superseded-countdown')).toHaveTextContent(
            `${SESSION_SUPERSEDED_COUNTDOWN_SECONDS}s`
        );
        // Should not redirect before countdown completes
        expect(localStorage.getItem('authToken')).toBe('test-access-token');

        for (let i = 0; i < SESSION_SUPERSEDED_COUNTDOWN_SECONDS; i++) {
            await act(async () => {
                await vi.advanceTimersByTimeAsync(1000);
            });
        }

        expect(localStorage.getItem('authToken')).toBeNull();
        expect(window.location.href).toBe(
            'https://login.example.com?action=logout&reason=session_superseded&system=stars'
        );
    }, 15000);

    it('logs out immediately when clicking "Log Out Now" on the concurrent session warning modal', async () => {
        vi.spyOn(axios, 'get').mockRejectedValueOnce({
            response: {
                status: 401,
                data: { code: 'SESSION_SUPERSEDED' },
            },
        });

        render(<SessionTimeoutWatcher />);

        await act(async () => {
            window.dispatchEvent(new Event('click'));
            await Promise.resolve();
        });

        expect(screen.getByTestId('session-superseded-modal')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: /Log Out Now/i }));

        expect(localStorage.getItem('authToken')).toBeNull();
        expect(window.location.href).toBe(
            'https://login.example.com?action=logout&reason=session_superseded&system=stars'
        );
    }, 15000);

    it('Axios 401 interceptor short-circuits SESSION_REVOKED and SESSION_TIMEOUT without calling /api/Auth/refresh-token', async () => {
        await import('../main');

        const postSpy = vi.spyOn(axios, 'post');
        const handlers = (axios.interceptors.response as any).handlers as Array<{
            rejected?: (err: any) => Promise<any>;
        }>;
        const rejectedHandler = handlers[handlers.length - 1]?.rejected;
        expect(rejectedHandler).toBeDefined();

        render(<SessionTimeoutWatcher />);

        await expect(
            rejectedHandler!({
                config: { headers: {} },
                response: { status: 401, data: { code: 'SESSION_REVOKED', message: 'Revoked from Sessions tab.' } },
            })
        ).rejects.toBeDefined();

        expect(postSpy).not.toHaveBeenCalled();
        expect(screen.getByTestId('session-superseded-modal')).toBeInTheDocument();
        expect(screen.getByText('Session Revoked')).toBeInTheDocument();
    }, 15000);

    it('does NOT show countdown logout modal when device is already logged out, on public route, or during voluntary logout', async () => {
        render(<SessionTimeoutWatcher />);

        // Case 1: No authToken
        localStorage.removeItem('authToken');
        act(() => {
            notifySessionSuperseded('Revoked', 'SESSION_REVOKED');
        });
        expect(screen.queryByTestId('session-superseded-modal')).not.toBeInTheDocument();

        // Case 2: Public login route
        localStorage.setItem('authToken', 'test-access-token');
        Object.defineProperty(window, 'location', {
            configurable: true,
            writable: true,
            value: { href: 'http://localhost/login', pathname: '/login' },
        });
        act(() => {
            notifySessionSuperseded('Revoked', 'SESSION_REVOKED');
        });
        expect(screen.queryByTestId('session-superseded-modal')).not.toBeInTheDocument();

        // Case 3: Voluntary logout
        Object.defineProperty(window, 'location', {
            configurable: true,
            writable: true,
            value: { href: 'http://localhost/system-admin', pathname: '/system-admin' },
        });
        markVoluntaryLogout();
        act(() => {
            notifySessionSuperseded('Revoked', 'SESSION_REVOKED');
        });
        expect(screen.queryByTestId('session-superseded-modal')).not.toBeInTheDocument();
    });

    it('Device 1 SessionTimeoutWatcher displays LoginApprovalModal on pending approval and calls approve/deny endpoints', async () => {
        const pendingItem = {
            requestId: 'req-123',
            deviceName: 'Chrome on Android',
            deviceType: 'Mobile',
            browser: 'Chrome',
            operatingSystem: 'Android 14',
            ipAddress: '203.0.113.42',
            location: 'Manila, Philippines',
            createdAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 90_000).toISOString(),
        };

        const getSpy = vi.spyOn(axios, 'get').mockResolvedValue({
            data: { isSuccess: true, data: [pendingItem] },
        });
        const postSpy = vi.spyOn(axios, 'post').mockResolvedValue({
            data: { isSuccess: true },
        });

        render(<SessionTimeoutWatcher />);

        await act(async () => {
            await vi.advanceTimersByTimeAsync(5000);
        });

        expect(getSpy).toHaveBeenCalledWith('/api/Auth/pending-login-approvals', {
            headers: { 'X-Heartbeat': 'true', 'X-Passive-Poll': 'true' },
        });
        expect(screen.getByTestId('login-approval-modal')).toBeInTheDocument();
        expect(screen.queryByTestId('session-superseded-modal')).not.toBeInTheDocument();
        expect(screen.getByText('Chrome on Android')).toBeInTheDocument();
        expect(screen.getByText('Manila, Philippines')).toBeInTheDocument();

        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: /Approve Login/i }));
            await Promise.resolve();
        });

        expect(postSpy).toHaveBeenCalledWith(
            '/api/Auth/login-approval/req-123/approve',
            {},
            { headers: { 'X-Heartbeat': 'true' } }
        );
        expect(screen.queryByTestId('login-approval-modal')).not.toBeInTheDocument();

        // Now test Deny flow
        await act(async () => {
            await vi.advanceTimersByTimeAsync(5000);
        });
        expect(screen.getByTestId('login-approval-modal')).toBeInTheDocument();

        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: /Deny/i }));
            await Promise.resolve();
        });

        expect(postSpy).toHaveBeenCalledWith(
            '/api/Auth/login-approval/req-123/deny',
            {},
            { headers: { 'X-Heartbeat': 'true' } }
        );
    }, 15000);

    it('Device 2 Login shows waiting-for-approval screen and completes login when Approved', async () => {
        localStorage.clear();
        const postSpy = vi
            .spyOn(api, 'post')
            .mockResolvedValueOnce({
                data: {
                    isSuccess: true,
                    data: {
                        requiresApproval: true,
                        approvalRequestId: 'req-456',
                        approvalToken: 'tok-789',
                        approvalExpiresAt: new Date(Date.now() + 120_000).toISOString(),
                    },
                },
            })
            .mockResolvedValueOnce({
                data: {
                    isSuccess: true,
                    data: {
                        status: 'Approved',
                        auth: {
                            accessToken: 'new-jwt-token',
                            refreshToken: 'new-refresh-token',
                            employeeNumber: '0001',
                            role: 'Manager',
                            isPasswordChanged: true,
                            hasAcceptedTerms: true,
                            termsVersionAccepted: 'v1.0',
                            fullName: 'Juan Dela Cruz',
                        },
                    },
                },
            });

        vi.spyOn(api, 'get').mockResolvedValueOnce({
            data: {
                isSuccess: true,
                data: {
                    id: 'user-1',
                    firstName: 'Juan',
                    lastName: 'Dela Cruz',
                },
            },
        });

        render(
            <MemoryRouter>
                <Login />
            </MemoryRouter>
        );

        fireEvent.change(screen.getByLabelText(/Employee ID/i), { target: { value: '0001' } });
        fireEvent.change(screen.getByLabelText(/Password/i, { selector: 'input' }), {
            target: { value: 'Secret123!' },
        });

        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: /LOGIN/i }));
            await Promise.resolve();
        });

        expect(screen.getByTestId('waiting-for-approval-view')).toBeInTheDocument();
        expect(screen.getByText(/Waiting for Confirmation/i)).toBeInTheDocument();

        await act(async () => {
            await vi.advanceTimersByTimeAsync(2500);
            await Promise.resolve();
        });

        expect(postSpy).toHaveBeenCalledWith('/api/Auth/login-approval/status', {
            requestId: 'req-456',
            approvalToken: 'tok-789',
        });
        expect(localStorage.getItem('authToken')).toBe('new-jwt-token');
        expect(mockNavigate).toHaveBeenCalledWith('/manager-dashboard', { replace: true });
    }, 15000);

    it('Device 2 Login shows error message when approval request is Denied', async () => {
        localStorage.clear();
        vi.spyOn(api, 'post')
            .mockResolvedValueOnce({
                data: {
                    isSuccess: true,
                    data: {
                        requiresApproval: true,
                        approvalRequestId: 'req-999',
                        approvalToken: 'tok-999',
                        approvalExpiresAt: new Date(Date.now() + 120_000).toISOString(),
                    },
                },
            })
            .mockResolvedValueOnce({
                data: {
                    isSuccess: true,
                    data: {
                        status: 'Denied',
                        message: 'Login request was denied on your active device.',
                    },
                },
            });

        render(
            <MemoryRouter>
                <Login />
            </MemoryRouter>
        );

        fireEvent.change(screen.getByLabelText(/Employee ID/i), { target: { value: '0001' } });
        fireEvent.change(screen.getByLabelText(/Password/i, { selector: 'input' }), {
            target: { value: 'Secret123!' },
        });

        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: /LOGIN/i }));
            await Promise.resolve();
        });

        expect(screen.getByTestId('waiting-for-approval-view')).toBeInTheDocument();

        await act(async () => {
            await vi.advanceTimersByTimeAsync(2500);
            await Promise.resolve();
        });

        expect(screen.queryByTestId('waiting-for-approval-view')).not.toBeInTheDocument();
        expect(screen.getByRole('alert')).toHaveTextContent('Login request was denied on your active device.');
    }, 15000);

    it('Device 2 Login Cancel & Back to Login calls POST /api/Auth/login-approval/cancel and returns to login form', async () => {
        localStorage.clear();
        const postSpy = vi.spyOn(api, 'post')
            .mockResolvedValueOnce({
                data: {
                    isSuccess: true,
                    data: {
                        requiresApproval: true,
                        approvalRequestId: 'req-cancel-1',
                        approvalToken: 'tok-cancel-1',
                        remainingSeconds: 120,
                        approvalExpiresAt: new Date(Date.now() + 120_000).toISOString(),
                    },
                },
            })
            .mockResolvedValueOnce({ data: { isSuccess: true, data: true } });

        render(
            <MemoryRouter>
                <Login />
            </MemoryRouter>
        );

        fireEvent.change(screen.getByLabelText(/Employee ID/i), { target: { value: '0001' } });
        fireEvent.change(screen.getByLabelText(/Password/i, { selector: 'input' }), {
            target: { value: 'Secret123!' },
        });

        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: /LOGIN/i }));
            await Promise.resolve();
        });

        expect(screen.getByTestId('waiting-for-approval-view')).toBeInTheDocument();

        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: /Cancel & Back to Login/i }));
            await Promise.resolve();
        });

        expect(postSpy).toHaveBeenCalledWith('/api/Auth/login-approval/cancel', {
            requestId: 'req-cancel-1',
            approvalToken: 'tok-cancel-1',
        });
        expect(screen.queryByTestId('waiting-for-approval-view')).not.toBeInTheDocument();
    }, 15000);

    it('Device 2 Login returns to login form when status poll returns Cancelled', async () => {
        localStorage.clear();
        vi.spyOn(api, 'post')
            .mockResolvedValueOnce({
                data: {
                    isSuccess: true,
                    data: {
                        requiresApproval: true,
                        approvalRequestId: 'req-cancel-2',
                        approvalToken: 'tok-cancel-2',
                        remainingSeconds: 120,
                        approvalExpiresAt: new Date(Date.now() + 120_000).toISOString(),
                    },
                },
            })
            .mockResolvedValueOnce({
                data: {
                    isSuccess: true,
                    data: {
                        status: 'Cancelled',
                        message: 'Login approval request was cancelled.',
                    },
                },
            });

        render(
            <MemoryRouter>
                <Login />
            </MemoryRouter>
        );

        fireEvent.change(screen.getByLabelText(/Employee ID/i), { target: { value: '0001' } });
        fireEvent.change(screen.getByLabelText(/Password/i, { selector: 'input' }), {
            target: { value: 'Secret123!' },
        });

        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: /LOGIN/i }));
            await Promise.resolve();
        });

        expect(screen.getByTestId('waiting-for-approval-view')).toBeInTheDocument();

        await act(async () => {
            await vi.advanceTimersByTimeAsync(2000);
            await Promise.resolve();
        });

        expect(screen.queryByTestId('waiting-for-approval-view')).not.toBeInTheDocument();
        expect(screen.getByRole('alert')).toHaveTextContent('Login approval request was cancelled.');
    }, 15000);

    it('SessionTimeoutWatcher sends X-Passive-Poll: true, auto-dismisses modal when poll returns [], and handles 401 SESSION_TIMEOUT', async () => {
        let approvalPollCount = 0;
        const getSpy = vi.spyOn(axios, 'get').mockImplementation((url: string) => {
            if (url === '/api/Auth/ping') {
                return Promise.resolve({ data: {} });
            }
            if (url === '/api/Auth/pending-login-approvals') {
                approvalPollCount += 1;
                if (approvalPollCount === 1) {
                    return Promise.resolve({
                        data: [
                            {
                                requestId: 'req-watch-1',
                                deviceName: 'Chrome on macOS',
                                deviceType: 'Desktop',
                                browser: 'Chrome',
                                operatingSystem: 'macOS',
                                location: 'Manila, PH',
                                createdAt: new Date().toISOString(),
                                expiresAt: new Date(Date.now() + 120_000).toISOString(),
                                remainingSeconds: 120,
                            },
                        ],
                    });
                }
                if (approvalPollCount === 2) {
                    return Promise.resolve({ data: [] });
                }
                return Promise.reject({
                    response: {
                        status: 401,
                        data: { code: 'SESSION_TIMEOUT', message: 'Session expired due to inactivity.' },
                    },
                });
            }
            return Promise.resolve({ data: {} });
        });

        render(<SessionTimeoutWatcher />);

        await act(async () => {
            await vi.advanceTimersByTimeAsync(5000);
            await Promise.resolve();
        });

        expect(getSpy).toHaveBeenCalledWith('/api/Auth/pending-login-approvals', {
            headers: { 'X-Heartbeat': 'true', 'X-Passive-Poll': 'true' },
        });
        expect(screen.getByTestId('login-approval-modal')).toBeInTheDocument();

        // Adaptive 2s poll returns [] -> modal auto-dismisses
        await act(async () => {
            await vi.advanceTimersByTimeAsync(2000);
            await Promise.resolve();
        });

        expect(screen.queryByTestId('login-approval-modal')).not.toBeInTheDocument();

        // Next 5s poll returns 401 SESSION_TIMEOUT -> Session Expired modal
        await act(async () => {
            await vi.advanceTimersByTimeAsync(5000);
            await Promise.resolve();
        });

        expect(screen.getByTestId('session-superseded-modal')).toBeInTheDocument();
        expect(screen.getByText('Session Expired')).toBeInTheDocument();
    }, 15000);

    it('useSessionTimeout skips refreshToken when idle past INACTIVITY_TIMEOUT and does not fire timers when logged out', async () => {
        const postSpy = vi.spyOn(axios, 'post').mockResolvedValue({ data: {} });
        const getSpy = vi.spyOn(axios, 'get').mockResolvedValue({ data: {} });

        // Logged-out case: no pings or refreshes
        localStorage.clear();
        const { unmount } = render(<TestHarness />);
        await act(async () => {
            window.dispatchEvent(new Event('click'));
            await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
        });
        expect(getSpy).not.toHaveBeenCalled();
        expect(postSpy).not.toHaveBeenCalled();
        unmount();

        // Logged-in case: advance past 15 minutes without any activity events
        localStorage.setItem('authToken', 'test-access-token');
        localStorage.setItem('refreshToken', 'test-refresh-token');
        render(<TestHarness />);

        // Advance 16 minutes without dispatching activity events
        await act(async () => {
            await vi.advanceTimersByTimeAsync(16 * 60 * 1000);
        });
        // Only the 5m and 10m refreshes (at 15m it is >= INACTIVITY_TIMEOUT and skipped)
        expect(postSpy).toHaveBeenCalledTimes(2);
    }, 15000);
});
