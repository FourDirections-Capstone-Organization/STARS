import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, screen, fireEvent } from '@testing-library/react';
import axios from 'axios';
import { useSessionTimeout } from '../components/Auth/useSessionTimeout';
import SessionTimeoutWatcher from '../components/Auth/SessionTimeoutWatcher';
import { SESSION_SUPERSEDED_COUNTDOWN_SECONDS } from '../components/Auth/sessionSuperseded';

vi.mock('../components/Auth/authRedirect', () => ({
    performLogout: vi.fn(),
    bootstrapIncomingAuth: vi.fn(),
    getCentralLoginUrl: () => 'https://login.example.com',
}));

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
        localStorage.setItem('authToken', 'test-access-token');
        localStorage.setItem('refreshToken', 'test-refresh-token');

        Object.defineProperty(window, 'location', {
            configurable: true,
            writable: true,
            value: { href: 'http://localhost/' },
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
});
