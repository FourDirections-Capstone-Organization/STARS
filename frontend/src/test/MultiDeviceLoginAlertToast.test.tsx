import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, screen, fireEvent } from '@testing-library/react';
import axios from 'axios';
import { useSessionTimeout, LOGIN_ALERT_TOAST_DURATION, getLoginAlertSeenKey, markLoginAlertSeen, isAuthTransitionRoute } from '../components/Auth/useSessionTimeout';
import SessionTimeoutWatcher from '../components/Auth/SessionTimeoutWatcher';
import { ToastProvider } from '../components/Toast/Toast';
import { NOTIFY_UPDATED_EVENT } from '../components/NotificationsTab/notificationMapper';
import { clearVoluntaryLogout } from '../components/Auth/sessionSuperseded';

vi.mock('../components/Auth/authRedirect', () => ({
    performLogout: vi.fn(),
    clearAuthStorage: () => {
        localStorage.removeItem('authToken');
        localStorage.removeItem('refreshToken');
    },
    getTabAuthItem: (k: string) => localStorage.getItem(k),
    setTabAuthItem: (k: string, v: string) => localStorage.setItem(k, v),
    removeTabAuthItem: (k: string) => localStorage.removeItem(k),
    getCentralLoginUrl: () => 'https://login.example.com',
}));

vi.mock('../components/Auth/useAppNavigate', () => ({
    useAppNavigate: vi.fn(),
    appNavigate: vi.fn(),
}));

const POLL_MS = 5000;

const loginAlert = (id = 'alert-1', overrides: Record<string, unknown> = {}) => ({
    id,
    title: 'New sign-in to your account',
    message: 'Your account was signed in on Windows PC.',
    deviceName: 'Windows PC',
    location: 'Manila, PH',
    createdAt: new Date().toISOString(),
    ...overrides,
});

function Harness() {
    useSessionTimeout();
    return null;
}

const renderHarness = () =>
    render(
        <ToastProvider>
            <Harness />
        </ToastProvider>
    );

/** Passive liveness polls only (the ones that ask for login alerts). */
const livenessCalls = (spy: ReturnType<typeof vi.spyOn>) =>
    spy.mock.calls.filter(([, config]) => (config as any)?.headers?.['X-Check-Login-Alert'] === 'true');

const tick = async (ms = POLL_MS) => {
    await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
    });
};

const setVisibility = (state: 'visible' | 'hidden') => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
};

describe('Multi-device login alert toast (useSessionTimeout)', () => {
    const originalLocation = window.location;
    let getSpy: ReturnType<typeof vi.spyOn>;
    let alertResponse: () => { status: number; data?: unknown };

    beforeEach(() => {
        vi.useFakeTimers();
        localStorage.clear();
        sessionStorage.clear();
        clearVoluntaryLogout();
        localStorage.setItem('authToken', 'test-access-token');
        localStorage.setItem('refreshToken', 'test-refresh-token');
        localStorage.setItem('userId', 'user-1');

        Object.defineProperty(window, 'location', {
            configurable: true,
            writable: true,
            value: { href: 'http://localhost/dashboard', pathname: '/dashboard' },
        });
        setVisibility('visible');

        alertResponse = () => ({ status: 204 });
        getSpy = vi.spyOn(axios, 'get').mockImplementation(async (_url: string, config: any) => {
            if (config?.headers?.['X-Check-Login-Alert'] === 'true') return alertResponse() as any;
            return { status: 204 } as any;
        });
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        Object.defineProperty(window, 'location', { configurable: true, writable: true, value: originalLocation });
    });

    it('asks every passive liveness poll whether another session signed in, via headers on GET /api/Auth/ping', async () => {
        renderHarness();
        await tick();

        const calls = livenessCalls(getSpy);
        expect(calls.length).toBeGreaterThan(0);
        const [url, config] = calls[0];
        expect(url).toBe('/api/Auth/ping');
        expect((config as any).headers).toMatchObject({
            'X-Heartbeat': 'true',
            'X-Passive-Poll': 'true',
            'X-Check-Login-Alert': 'true',
        });
        // Nothing seen yet: no last-seen header
        expect((config as any).headers).not.toHaveProperty('X-Last-Login-Alert-Id');
    });

    it('sends the last alert id this browser showed as X-Last-Login-Alert-Id', async () => {
        localStorage.setItem('stars_seen_login_alert_user-1', 'seen-42');
        renderHarness();
        await tick();

        const [, config] = livenessCalls(getSpy)[0];
        expect((config as any).headers['X-Last-Login-Alert-Id']).toBe('seen-42');
    });

    it('keys the seen alert per user, so another account on the same browser starts fresh', () => {
        localStorage.setItem('userId', 'user-1');
        expect(getLoginAlertSeenKey()).toBe('stars_seen_login_alert_user-1');
        localStorage.setItem('userId', 'user-2');
        expect(getLoginAlertSeenKey()).toBe('stars_seen_login_alert_user-2');
    });

    it('shows a dismissible warning toast with device and location when another session signs in (200 { loginAlert })', async () => {
        alertResponse = () => ({ status: 200, data: { loginAlert: loginAlert('alert-1') } });
        renderHarness();
        await tick();

        const toast = screen.getByText(/New sign-in to your account: Windows PC · Manila, PH/);
        expect(toast.textContent).toContain("If this wasn't you, review your active sessions.");
        expect(toast.closest('.toast')).toHaveClass('toast-warning');
        expect(screen.getByRole('button', { name: 'Dismiss' })).toBeInTheDocument();
        expect(localStorage.getItem('stars_seen_login_alert_user-1')).toBe('alert-1');
    });

    it('dismisses itself after the six second duration', async () => {
        expect(LOGIN_ALERT_TOAST_DURATION).toBe(6000);
        alertResponse = () => ({ status: 200, data: { loginAlert: loginAlert('alert-1') } });
        renderHarness();
        await tick();
        expect(screen.getByText(/New sign-in to your account/)).toBeInTheDocument();

        await tick(LOGIN_ALERT_TOAST_DURATION - 500);
        expect(screen.queryByText(/New sign-in to your account/)).toBeInTheDocument();

        await tick(1500);
        expect(screen.queryByText(/New sign-in to your account/)).not.toBeInTheDocument();
    });

    it('the X button dismisses the toast early', async () => {
        alertResponse = () => ({ status: 200, data: { loginAlert: loginAlert('alert-1') } });
        renderHarness();
        await tick();

        fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
        await tick(1000);

        expect(screen.queryByText(/New sign-in to your account/)).not.toBeInTheDocument();
    });

    it('tells the bell and the Notifications tab to refresh, carrying the alert', async () => {
        const heard = vi.fn();
        window.addEventListener(NOTIFY_UPDATED_EVENT, heard);
        alertResponse = () => ({ status: 200, data: { loginAlert: loginAlert('alert-9') } });
        renderHarness();
        await tick();

        expect(heard).toHaveBeenCalledTimes(1);
        const detail = (heard.mock.calls[0][0] as CustomEvent).detail;
        expect(detail.source).toBe('login-alert');
        expect(detail.loginAlert.id).toBe('alert-9');
        window.removeEventListener(NOTIFY_UPDATED_EVENT, heard);
    });

    it('shows nothing on 204 No Content (no new sign-in elsewhere)', async () => {
        const heard = vi.fn();
        window.addEventListener(NOTIFY_UPDATED_EVENT, heard);
        renderHarness();
        await tick();
        await tick();

        expect(livenessCalls(getSpy).length).toBeGreaterThan(0);
        expect(screen.queryByRole('status')).not.toBeInTheDocument();
        expect(heard).not.toHaveBeenCalled();
        window.removeEventListener(NOTIFY_UPDATED_EVENT, heard);
    });

    it('ignores a 200 that carries no loginAlert id', async () => {
        alertResponse = () => ({ status: 200, data: { loginAlert: { title: 'x' } } });
        renderHarness();
        await tick();

        expect(screen.queryByRole('status')).not.toBeInTheDocument();
    });

    // EC-3: several tabs of one device
    it('toasts a given alert once even when the server repeats it on later ticks', async () => {
        const heard = vi.fn();
        window.addEventListener(NOTIFY_UPDATED_EVENT, heard);
        alertResponse = () => ({ status: 200, data: { loginAlert: loginAlert('alert-1') } });
        renderHarness();
        await tick();
        expect(screen.getAllByText(/New sign-in to your account/)).toHaveLength(1);

        // Let the first toast expire, then let several more polls repeat the same alert
        await tick(LOGIN_ALERT_TOAST_DURATION + 1000);
        await tick();
        await tick();

        expect(screen.queryByText(/New sign-in to your account/)).not.toBeInTheDocument();
        expect(heard).toHaveBeenCalledTimes(1);
        window.removeEventListener(NOTIFY_UPDATED_EVENT, heard);
    });

    it('does not toast an alert another tab of this device has already shown', async () => {
        localStorage.setItem('stars_seen_login_alert_user-1', 'alert-1');
        alertResponse = () => ({ status: 200, data: { loginAlert: loginAlert('alert-1') } });
        renderHarness();
        await tick();

        expect(screen.queryByRole('status')).not.toBeInTheDocument();
    });

    it('toasts a newer alert after an older one was shown', async () => {
        let current = 'alert-1';
        alertResponse = () => ({ status: 200, data: { loginAlert: loginAlert(current, { deviceName: current === 'alert-1' ? 'Windows PC' : 'iPhone' }) } });
        renderHarness();
        await tick();
        expect(screen.getByText(/Windows PC/)).toBeInTheDocument();

        current = 'alert-2';
        await tick();

        expect(screen.getByText(/iPhone/)).toBeInTheDocument();
        expect(localStorage.getItem('stars_seen_login_alert_user-1')).toBe('alert-2');
    });

    it('refreshes this tab’s notifications — without a second toast — when another tab shows the alert', async () => {
        const heard = vi.fn();
        window.addEventListener(NOTIFY_UPDATED_EVENT, heard);
        renderHarness();
        await tick();

        act(() => {
            window.dispatchEvent(new StorageEvent('storage', {
                key: 'stars_seen_login_alert_user-1', newValue: 'alert-7', oldValue: null,
            }));
        });

        expect(heard).toHaveBeenCalledTimes(1);
        expect((heard.mock.calls[0][0] as CustomEvent).detail).toMatchObject({ source: 'login-alert', loginAlertId: 'alert-7' });
        expect(screen.queryByRole('status')).not.toBeInTheDocument();
        window.removeEventListener(NOTIFY_UPDATED_EVENT, heard);
    });

    it('ignores storage changes for other keys, other users and removals', () => {
        const heard = vi.fn();
        window.addEventListener(NOTIFY_UPDATED_EVENT, heard);
        renderHarness();

        act(() => {
            window.dispatchEvent(new StorageEvent('storage', { key: 'something_else', newValue: 'x', oldValue: null }));
            window.dispatchEvent(new StorageEvent('storage', { key: 'stars_seen_login_alert_user-2', newValue: 'x', oldValue: null }));
            window.dispatchEvent(new StorageEvent('storage', { key: 'stars_seen_login_alert_user-1', newValue: null, oldValue: 'x' }));
        });

        expect(heard).not.toHaveBeenCalled();
        window.removeEventListener(NOTIFY_UPDATED_EVENT, heard);
    });

    // EC-4: hidden tab
    it('makes no liveness request while the tab is hidden, then checks immediately when it becomes visible', async () => {
        alertResponse = () => ({ status: 200, data: { loginAlert: loginAlert('alert-1') } });
        setVisibility('hidden');
        renderHarness();
        await tick(POLL_MS * 4);

        expect(livenessCalls(getSpy)).toHaveLength(0);
        expect(screen.queryByRole('status')).not.toBeInTheDocument();

        setVisibility('visible');
        await act(async () => {
            document.dispatchEvent(new Event('visibilitychange'));
            await Promise.resolve();
        });
        await tick(10);

        expect(livenessCalls(getSpy).length).toBeGreaterThanOrEqual(1);
        expect(screen.getByText(/New sign-in to your account/)).toBeInTheDocument();
    });

    it('checks right away when the window regains focus (throttled)', async () => {
        renderHarness();
        await tick(POLL_MS - 100);
        const before = livenessCalls(getSpy).length;

        await tick(3000);
        await act(async () => {
            window.dispatchEvent(new Event('focus'));
            await Promise.resolve();
        });
        await tick(10);

        expect(livenessCalls(getSpy).length).toBeGreaterThan(before);
    });

    it('does not poll at all when no one is signed in on this device', async () => {
        localStorage.removeItem('authToken');
        renderHarness();
        await tick(POLL_MS * 3);

        expect(livenessCalls(getSpy)).toHaveLength(0);
    });

    // ── Same-browser self-login suppression and auth-route guard ─────────────

    it('markLoginAlertSeen records the alert under the user key so sibling tabs do not toast it', async () => {
        markLoginAlertSeen('own-alert', 'user-1');
        expect(localStorage.getItem('stars_seen_login_alert_user-1')).toBe('own-alert');

        alertResponse = () => ({ status: 200, data: { loginAlert: loginAlert('own-alert') } });
        renderHarness();
        await tick();

        expect(screen.queryByRole('status')).not.toBeInTheDocument();
        // The next poll reports it as the last seen alert
        const [, config] = livenessCalls(getSpy)[0];
        expect((config as any).headers['X-Last-Login-Alert-Id']).toBe('own-alert');
    });

    it('markLoginAlertSeen still notifies other tabs through the storage event without a toast', async () => {
        const heard = vi.fn();
        window.addEventListener(NOTIFY_UPDATED_EVENT, heard);
        renderHarness();
        await tick();

        // The login tab writes the key; this tab receives the storage event
        markLoginAlertSeen('own-alert');
        act(() => {
            window.dispatchEvent(new StorageEvent('storage', {
                key: 'stars_seen_login_alert_user-1', newValue: 'own-alert', oldValue: null,
            }));
        });

        expect(heard).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole('status')).not.toBeInTheDocument();
        window.removeEventListener(NOTIFY_UPDATED_EVENT, heard);
    });

    it('markLoginAlertSeen falls back to the current user, ignores empty ids and survives storage errors', () => {
        markLoginAlertSeen('a-1');
        expect(localStorage.getItem('stars_seen_login_alert_user-1')).toBe('a-1');

        markLoginAlertSeen(null);
        markLoginAlertSeen(undefined);
        markLoginAlertSeen('');
        expect(localStorage.getItem('stars_seen_login_alert_user-1')).toBe('a-1');

        const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
            throw new Error('QuotaExceededError');
        });
        expect(() => markLoginAlertSeen('a-2', 'user-1')).not.toThrow();
        setItem.mockRestore();
    });

    it.each(['/', '/login', '/set-password', '/onboarding', '/terms-and-conditions', '/verify-email', '/reset-password', '/change-password', '/Onboarding/'])(
        'isAuthTransitionRoute is true for %s',
        (path) => {
            expect(isAuthTransitionRoute(path)).toBe(true);
        }
    );

    it.each(['/SystemAdmin_Dashboard', '/OpAdmin_Dashboard', '/OpEmployee_Dashboard', '/dashboard', '/tasks'])(
        'isAuthTransitionRoute is false for %s',
        (path) => {
            expect(isAuthTransitionRoute(path)).toBe(false);
        }
    );

    it.each(['/set-password', '/onboarding', '/terms-and-conditions'])(
        'omits X-Check-Login-Alert on %s but keeps the passive liveness check',
        async (path) => {
            (window.location as any).pathname = path;
            alertResponse = () => ({ status: 200, data: { loginAlert: loginAlert('alert-1') } });
            renderHarness();
            await tick();

            const passive = getSpy.mock.calls.filter(([, config]) => (config as any)?.headers?.['X-Passive-Poll'] === 'true');
            expect(passive.length).toBeGreaterThan(0);
            for (const [url, config] of passive) {
                expect(url).toBe('/api/Auth/ping');
                expect((config as any).headers).not.toHaveProperty('X-Check-Login-Alert');
                expect((config as any).headers).not.toHaveProperty('X-Last-Login-Alert-Id');
            }
            expect(screen.queryByRole('status')).not.toBeInTheDocument();
        }
    );

    it.each(['/SystemAdmin_Dashboard', '/OpAdmin_Dashboard', '/OpEmployee_Dashboard'])(
        'sends X-Check-Login-Alert on the %s dashboard',
        async (path) => {
            (window.location as any).pathname = path;
            renderHarness();
            await tick();

            expect(livenessCalls(getSpy).length).toBeGreaterThan(0);
        }
    );

    it('still shows the toast when localStorage is unavailable', async () => {
        alertResponse = () => ({ status: 200, data: { loginAlert: loginAlert('alert-1') } });
        const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation((key: string) => {
            if (key.startsWith('stars_seen_login_alert_')) throw new Error('QuotaExceededError');
        });
        renderHarness();
        await tick();

        expect(screen.getByText(/New sign-in to your account/)).toBeInTheDocument();
        setItem.mockRestore();
    });
});

// EC-8: the revoked-session flow is unchanged
describe('SESSION_REVOKED handling is untouched by the login alert poll', () => {
    const originalLocation = window.location;

    beforeEach(() => {
        vi.useFakeTimers();
        localStorage.clear();
        clearVoluntaryLogout();
        localStorage.setItem('authToken', 'test-access-token');
        localStorage.setItem('refreshToken', 'test-refresh-token');
        localStorage.setItem('userId', 'user-1');
        Object.defineProperty(window, 'location', {
            configurable: true,
            writable: true,
            value: { href: 'http://localhost/dashboard', pathname: '/dashboard' },
        });
        setVisibility('visible');
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        Object.defineProperty(window, 'location', { configurable: true, writable: true, value: originalLocation });
    });

    it('opens the session-ended modal on 401 SESSION_REVOKED and shows no login-alert toast', async () => {
        vi.spyOn(axios, 'get').mockRejectedValue({
            response: { status: 401, data: { code: 'SESSION_REVOKED', message: 'This session was revoked.' } },
        });

        render(
            <ToastProvider>
                <SessionTimeoutWatcher />
            </ToastProvider>
        );
        await act(async () => {
            await vi.advanceTimersByTimeAsync(POLL_MS);
        });

        expect(screen.getByTestId('session-superseded-modal')).toBeInTheDocument();
        expect(screen.getByText('Session Revoked')).toBeInTheDocument();
        expect(screen.queryByText(/New sign-in to your account/)).not.toBeInTheDocument();
    });

    it('a revoked session never records a login alert as seen', async () => {
        vi.spyOn(axios, 'get').mockRejectedValue({
            response: { status: 401, data: { code: 'SESSION_REVOKED' } },
        });

        render(
            <ToastProvider>
                <SessionTimeoutWatcher />
            </ToastProvider>
        );
        await act(async () => {
            await vi.advanceTimersByTimeAsync(POLL_MS);
        });

        expect(localStorage.getItem('stars_seen_login_alert_user-1')).toBeNull();
    });
});
