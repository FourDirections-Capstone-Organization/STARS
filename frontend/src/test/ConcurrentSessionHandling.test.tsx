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

    it('SessionTimeoutWatcher makes 0 calls to /api/Auth/pending-login-approvals and renders no approval modal', async () => {
        const getSpy = vi.spyOn(axios, 'get').mockResolvedValue({ data: {} });
        const postSpy = vi.spyOn(axios, 'post').mockResolvedValue({ data: {} });

        render(<SessionTimeoutWatcher />);

        await act(async () => {
            await vi.advanceTimersByTimeAsync(60_000);
        });

        const calledUrls = [...getSpy.mock.calls, ...postSpy.mock.calls].map((call) => String(call[0]));
        expect(calledUrls.some((url) => url.includes('pending-login-approvals'))).toBe(false);
        expect(calledUrls.some((url) => url.includes('login-approval'))).toBe(false);
        expect(screen.queryByTestId('login-approval-modal')).not.toBeInTheDocument();
        expect(screen.queryByTestId('session-superseded-modal')).not.toBeInTheDocument();
    }, 15000);

    it('SessionTimeoutWatcher still shows the Session Expired countdown modal on heartbeat 401 SESSION_TIMEOUT', async () => {
        vi.spyOn(axios, 'get').mockRejectedValueOnce({
            response: {
                status: 401,
                data: { code: 'SESSION_TIMEOUT', message: 'Session expired due to inactivity.' },
            },
        });

        render(<SessionTimeoutWatcher />);

        await act(async () => {
            window.dispatchEvent(new Event('click'));
            await Promise.resolve();
        });

        expect(screen.getByTestId('session-superseded-modal')).toBeInTheDocument();
        expect(screen.getByText('Session Expired')).toBeInTheDocument();
        expect(screen.getByTestId('session-superseded-countdown')).toHaveTextContent(
            `${SESSION_SUPERSEDED_COUNTDOWN_SECONDS}s`
        );
    }, 15000);

    describe('Direct STARS login: email OTP MFA', () => {
        const mfaLoginResponse = {
            data: {
                isSuccess: true,
                data: {
                    requiresMfa: true,
                    mfaChallengeId: 'chal-123',
                    mfaChallengeToken: 'chal-token-xyz',
                    maskedEmail: 'j***n@speedex.com',
                    mfaExpiresAt: new Date(Date.now() + 300_000).toISOString(),
                    remainingSeconds: 300,
                    resendCooldownSeconds: 60,
                    accessToken: '',
                    refreshToken: '',
                },
            },
        };

        const authPayload = {
            accessToken: 'mfa-jwt-token',
            refreshToken: 'mfa-refresh-token',
            employeeNumber: '0001',
            role: 'Manager',
            isPasswordChanged: true,
            hasAcceptedTerms: true,
            termsVersionAccepted: 'v1.0',
            fullName: 'Juan Dela Cruz',
        };

        function apiError(status: number, body: Record<string, unknown>, headers: Record<string, string> = {}) {
            return { response: { status, data: { isSuccess: false, ...body }, headers } };
        }

        async function submitPassword() {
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
                fireEvent.click(screen.getByRole('button', { name: /^LOGIN$/i }));
                await Promise.resolve();
            });
        }

        async function enterCode(code: string) {
            fireEvent.change(screen.getByLabelText(/Verification Code/i), { target: { value: code } });
            await act(async () => {
                fireEvent.click(screen.getByRole('button', { name: /Verify & Sign In/i }));
                await Promise.resolve();
            });
        }

        beforeEach(() => {
            localStorage.clear();
        });

        it('requiresMfa shows the OTP view; a valid code calls /mfa/verify and completes login', async () => {
            const postSpy = vi.spyOn(api, 'post')
                .mockResolvedValueOnce(mfaLoginResponse as any)
                .mockResolvedValueOnce({ data: { isSuccess: true, data: authPayload } } as any);
            vi.spyOn(api, 'get').mockResolvedValueOnce({
                data: { isSuccess: true, data: { id: 'user-1', firstName: 'Juan', lastName: 'Dela Cruz' } },
            } as any);

            await submitPassword();

            expect(screen.getByTestId('mfa-otp-view')).toBeInTheDocument();
            expect(screen.getByTestId('mfa-masked-email')).toHaveTextContent('j***n@speedex.com');
            expect(screen.getByTestId('mfa-otp-countdown')).toHaveTextContent('05:00');
            // Session is not issued before OTP verification
            expect(localStorage.getItem('authToken')).toBeNull();
            // Password step must not leave the password in the form state
            expect(screen.queryByLabelText(/Password/i, { selector: 'input' })).not.toBeInTheDocument();

            // Non-digits are stripped and input is capped at 6 digits
            fireEvent.change(screen.getByLabelText(/Verification Code/i), { target: { value: '12a34-5678' } });
            expect(screen.getByLabelText(/Verification Code/i)).toHaveValue('123456');

            await act(async () => {
                fireEvent.click(screen.getByRole('button', { name: /Verify & Sign In/i }));
                await Promise.resolve();
            });

            expect(postSpy).toHaveBeenCalledWith('/api/Auth/mfa/verify', {
                challengeId: 'chal-123',
                challengeToken: 'chal-token-xyz',
                code: '123456',
            });
            expect(localStorage.getItem('authToken')).toBe('mfa-jwt-token');
            expect(localStorage.getItem('refreshToken')).toBe('mfa-refresh-token');
            expect(mockNavigate).toHaveBeenCalledWith('/manager-dashboard', { replace: true });
        }, 15000);

        it('an incomplete requiresMfa response shows an error and never routes to onboarding', async () => {
            vi.spyOn(api, 'post').mockResolvedValueOnce({
                data: { isSuccess: true, data: { requiresMfa: true, isPasswordChanged: false, accessToken: '' } },
            } as any);

            await submitPassword();

            expect(screen.queryByTestId('mfa-otp-view')).not.toBeInTheDocument();
            expect(screen.getByText(/Unable to start verification/i)).toBeInTheDocument();
            expect(mockNavigate).not.toHaveBeenCalled();
            expect(localStorage.getItem('authToken')).toBeNull();
        }, 15000);

        it('MFA_INVALID_CODE keeps the OTP view, clears the input and shows remaining attempts', async () => {
            vi.spyOn(api, 'post')
                .mockResolvedValueOnce(mfaLoginResponse as any)
                .mockRejectedValueOnce(apiError(400, {
                    code: 'MFA_INVALID_CODE',
                    message: 'Invalid verification code.',
                    remainingAttempts: 3,
                }));

            await submitPassword();
            await enterCode('000000');

            expect(screen.getByTestId('mfa-otp-view')).toBeInTheDocument();
            expect(screen.getByRole('alert')).toHaveTextContent('Invalid verification code. 3 attempts remaining.');
            expect(screen.getByLabelText(/Verification Code/i)).toHaveValue('');
            expect(localStorage.getItem('authToken')).toBeNull();
        }, 15000);

        it('MFA_LOCKED (429) leaves the OTP view and returns to the login form with the lockout message', async () => {
            vi.spyOn(api, 'post')
                .mockResolvedValueOnce(mfaLoginResponse as any)
                .mockRejectedValueOnce(apiError(429, {
                    code: 'MFA_LOCKED',
                    message: 'Too many invalid verification codes. Please try again in 15 minute(s).',
                    retryAfterSeconds: 900,
                }, { 'retry-after': '900' }));

            await submitPassword();
            await enterCode('999999');

            expect(screen.queryByTestId('mfa-otp-view')).not.toBeInTheDocument();
            expect(screen.getByRole('button', { name: /^LOGIN$/i })).toBeInTheDocument();
            expect(screen.getByRole('alert')).toHaveTextContent('Please try again in 15 minute(s).');
            expect(mockNavigate).not.toHaveBeenCalled();
        }, 15000);

        it('Resend Code is gated by the 60s cooldown, then calls /mfa/resend and restarts the countdown', async () => {
            const postSpy = vi.spyOn(api, 'post')
                .mockResolvedValueOnce(mfaLoginResponse as any)
                .mockResolvedValueOnce({
                    data: {
                        isSuccess: true,
                        data: {
                            expiresAt: new Date(Date.now() + 360_000).toISOString(),
                            remainingSeconds: 300,
                            resendCooldownSeconds: 60,
                            resendsRemaining: 2,
                        },
                    },
                } as any);

            await submitPassword();

            const resendBtn = () => screen.getByRole('button', { name: /Resend/i });
            expect(resendBtn()).toBeDisabled();
            expect(resendBtn()).toHaveTextContent('Resend in 60s');

            await act(async () => {
                await vi.advanceTimersByTimeAsync(60_000);
            });

            expect(resendBtn()).toBeEnabled();
            expect(screen.getByTestId('mfa-otp-countdown')).toHaveTextContent('04:00');

            await act(async () => {
                fireEvent.click(resendBtn());
                await Promise.resolve();
            });

            expect(postSpy).toHaveBeenCalledWith('/api/Auth/mfa/resend', {
                challengeId: 'chal-123',
                challengeToken: 'chal-token-xyz',
            });
            expect(screen.getByTestId('mfa-otp-countdown')).toHaveTextContent('05:00');
            expect(resendBtn()).toBeDisabled();
            expect(screen.getByRole('alert')).toHaveTextContent('A new verification code was sent to j***n@speedex.com.');
        }, 15000);

        it('MFA_MAX_RESENDS_REACHED disables further resends', async () => {
            vi.spyOn(api, 'post')
                .mockResolvedValueOnce(mfaLoginResponse as any)
                .mockRejectedValueOnce(apiError(400, {
                    code: 'MFA_MAX_RESENDS_REACHED',
                    message: 'You have reached the maximum number of code resends. Please sign in again.',
                }));

            await submitPassword();
            await act(async () => {
                await vi.advanceTimersByTimeAsync(60_000);
            });
            await act(async () => {
                fireEvent.click(screen.getByRole('button', { name: /Resend/i }));
                await Promise.resolve();
            });

            expect(screen.getByRole('button', { name: /No Resends Left/i })).toBeDisabled();
            expect(screen.getByRole('alert')).toHaveTextContent('maximum number of code resends');
        }, 15000);

        it('an expired code disables Verify and prompts for a new code', async () => {
            vi.spyOn(api, 'post').mockResolvedValueOnce(mfaLoginResponse as any);

            await submitPassword();
            fireEvent.change(screen.getByLabelText(/Verification Code/i), { target: { value: '123456' } });
            expect(screen.getByRole('button', { name: /Verify & Sign In/i })).toBeEnabled();

            await act(async () => {
                await vi.advanceTimersByTimeAsync(300_000);
            });

            expect(screen.getByTestId('mfa-otp-countdown')).toHaveTextContent('Code expired. Request a new code.');
            expect(screen.getByRole('button', { name: /Verify & Sign In/i })).toBeDisabled();
            expect(screen.getByRole('button', { name: /Resend/i })).toBeEnabled();
        }, 15000);

        it('Cancel & Back to Login calls /mfa/cancel and returns to the login form', async () => {
            const postSpy = vi.spyOn(api, 'post')
                .mockResolvedValueOnce(mfaLoginResponse as any)
                .mockResolvedValueOnce({ data: { isSuccess: true, data: true } } as any);

            await submitPassword();

            await act(async () => {
                fireEvent.click(screen.getByRole('button', { name: /Cancel & Back to Login/i }));
                await Promise.resolve();
            });

            expect(postSpy).toHaveBeenCalledWith('/api/Auth/mfa/cancel', {
                challengeId: 'chal-123',
                challengeToken: 'chal-token-xyz',
            });
            expect(screen.queryByTestId('mfa-otp-view')).not.toBeInTheDocument();
            expect(screen.getByRole('button', { name: /^LOGIN$/i })).toBeInTheDocument();
            const calledUrls = postSpy.mock.calls.map((call) => String(call[0]));
            expect(calledUrls.some((url) => url.includes('login-approval'))).toBe(false);
        }, 15000);
    });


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
