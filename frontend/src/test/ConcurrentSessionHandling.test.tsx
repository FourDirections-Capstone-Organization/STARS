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
    emitLoginSignal: vi.fn(),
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
                    message: 'Your session has ended.',
                },
            },
        });

        render(<SessionTimeoutWatcher />);

        await act(async () => {
            window.dispatchEvent(new Event('click'));
            await Promise.resolve();
        });

        expect(screen.getByTestId('session-superseded-modal')).toBeInTheDocument();
        expect(screen.getByText('Session Ended')).toBeInTheDocument();
        expect(screen.getByText('Your session has ended.')).toBeInTheDocument();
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
        // Email code already dispatched (emailCodeSent) -> straight to the email OTP view.
        const mfaLoginResponse = {
            data: {
                isSuccess: true,
                data: {
                    requiresMfa: true,
                    mfaChallengeId: 'chal-123',
                    mfaChallengeToken: 'chal-token-xyz',
                    maskedEmail: 'j***n@speedex.com',
                    availableMfaMethods: ['totp', 'email'],
                    emailCodeSent: true,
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
                method: 'email',
                rememberDevice: false,
            }, { baseURL: '', withCredentials: true });
            expect(localStorage.getItem('authToken')).toBe('mfa-jwt-token');
            expect(localStorage.getItem('refreshToken')).toBe('mfa-refresh-token');
            expect(mockNavigate).toHaveBeenCalledWith('/manager-dashboard', { replace: true });
        }, 15000);

        it('trust-this-device checkbox is unchecked by default, carries cookies on login, and sends rememberDevice: true when checked', async () => {
            const postSpy = vi.spyOn(api, 'post')
                .mockResolvedValueOnce(mfaLoginResponse as any)
                .mockResolvedValueOnce({ data: { isSuccess: true, data: authPayload } } as any);
            vi.spyOn(api, 'get').mockResolvedValueOnce({
                data: { isSuccess: true, data: { id: 'user-1', firstName: 'Juan', lastName: 'Dela Cruz' } },
            } as any);

            await submitPassword();

            expect(postSpy.mock.calls[0][0]).toBe('/api/Auth/login');
            expect(postSpy.mock.calls[0][2]).toEqual({ baseURL: '', withCredentials: true });

            const checkbox = screen.getByTestId('mfa-remember-device') as HTMLInputElement;
            expect(checkbox.checked).toBe(false);
            expect(screen.getByText('Trust this device for 30 days')).toBeInTheDocument();
            fireEvent.click(checkbox);
            expect(checkbox.checked).toBe(true);

            await enterCode('123456');

            expect(postSpy).toHaveBeenCalledWith('/api/Auth/mfa/verify', {
                challengeId: 'chal-123',
                challengeToken: 'chal-token-xyz',
                code: '123456',
                method: 'email',
                rememberDevice: true,
            }, { baseURL: '', withCredentials: true });
        }, 15000);

        it('trust-this-device choice resets after cancelling back to login', async () => {
            vi.spyOn(api, 'post').mockResolvedValue(mfaLoginResponse as any);

            await submitPassword();
            fireEvent.click(screen.getByTestId('mfa-remember-device'));
            expect((screen.getByTestId('mfa-remember-device') as HTMLInputElement).checked).toBe(true);

            await act(async () => {
                fireEvent.click(screen.getByRole('button', { name: /Cancel & Back to Login/i }));
                await Promise.resolve();
            });
            fireEvent.change(screen.getByLabelText(/Employee ID/i), { target: { value: '0001' } });
            fireEvent.change(screen.getByLabelText(/Password/i, { selector: 'input' }), {
                target: { value: 'Secret123!' },
            });
            await act(async () => {
                fireEvent.click(screen.getByRole('button', { name: /^LOGIN$/i }));
                await Promise.resolve();
            });

            expect((screen.getByTestId('mfa-remember-device') as HTMLInputElement).checked).toBe(false);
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

    describe('Direct STARS login: method chooser (deferred email dispatch + authenticator app)', () => {
        const deferredResponse = (methods: string[]) => ({
            data: {
                isSuccess: true,
                data: {
                    requiresMfa: true,
                    mfaChallengeId: 'chal-456',
                    mfaChallengeToken: 'chal-token-abc',
                    maskedEmail: 'j***n@speedex.com',
                    availableMfaMethods: methods,
                    emailCodeSent: false,
                    mfaExpiresAt: new Date(Date.now() + 300_000).toISOString(),
                    remainingSeconds: 300,
                    accessToken: '',
                    refreshToken: '',
                },
            },
        });

        const sendEmailResponse = {
            data: {
                isSuccess: true,
                data: {
                    expiresAt: new Date(Date.now() + 300_000).toISOString(),
                    remainingSeconds: 300,
                    resendCooldownSeconds: 60,
                    resendsRemaining: 3,
                },
            },
        };

        const authPayload = {
            accessToken: 'chooser-jwt',
            refreshToken: 'chooser-refresh',
            employeeNumber: '0001',
            role: 'Manager',
            isPasswordChanged: true,
            hasAcceptedTerms: true,
            termsVersionAccepted: 'v1.0',
            fullName: 'Juan Dela Cruz',
        };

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

        async function click(testId: string) {
            await act(async () => {
                fireEvent.click(screen.getByTestId(testId));
                await Promise.resolve();
            });
        }

        async function verifyWith(code: string) {
            fireEvent.change(screen.getByLabelText(/Verification Code/i), { target: { value: code } });
            await act(async () => {
                fireEvent.click(screen.getByRole('button', { name: /Verify & Sign In/i }));
                await Promise.resolve();
            });
        }

        beforeEach(() => {
            localStorage.clear();
        });

        it('shows the chooser first and sends no email until Email is picked', async () => {
            const postSpy = vi.spyOn(api, 'post').mockResolvedValueOnce(deferredResponse(['totp', 'email']) as any);

            await submitPassword();

            expect(screen.getByTestId('mfa-method-chooser')).toBeInTheDocument();
            expect(screen.getByText('Choose Verification Method')).toBeInTheDocument();
            expect(screen.getByTestId('mfa-method-totp')).toBeEnabled();
            expect(screen.getByTestId('mfa-masked-email')).toHaveTextContent('j***n@speedex.com');
            expect(screen.queryByTestId('mfa-otp-view')).not.toBeInTheDocument();
            expect(postSpy.mock.calls.map((c) => String(c[0]))).toEqual(['/api/Auth/login']);
        }, 15000);

        it('disables the Authenticator App option when it is not enrolled', async () => {
            vi.spyOn(api, 'post').mockResolvedValueOnce(deferredResponse(['email']) as any);

            await submitPassword();

            expect(screen.queryByTestId('mfa-method-totp')).not.toBeInTheDocument();
            expect(screen.getByTestId('mfa-method-totp-disabled')).toHaveTextContent('Not set up');
            expect(screen.getByTestId('mfa-method-email')).toBeEnabled();
        }, 15000);

        it('Authenticator App path verifies with method "totp" and makes zero send-email calls', async () => {
            const postSpy = vi.spyOn(api, 'post')
                .mockResolvedValueOnce(deferredResponse(['totp', 'email']) as any)
                .mockResolvedValueOnce({ data: { isSuccess: true, data: authPayload } } as any);
            vi.spyOn(api, 'get').mockResolvedValueOnce({
                data: { isSuccess: true, data: { id: 'user-1', firstName: 'Juan', lastName: 'Dela Cruz' } },
            } as any);

            await submitPassword();
            await click('mfa-method-totp');

            expect(screen.getByTestId('mfa-otp-view')).toBeInTheDocument();
            expect(screen.getByTestId('mfa-totp-notice')).toHaveTextContent('authenticator app');
            expect(screen.queryByRole('button', { name: /Resend/i })).not.toBeInTheDocument();

            await verifyWith('654321');

            expect(postSpy).toHaveBeenCalledWith('/api/Auth/mfa/verify', {
                challengeId: 'chal-456',
                challengeToken: 'chal-token-abc',
                code: '654321',
                method: 'totp',
                rememberDevice: false,
            }, { baseURL: '', withCredentials: true });
            expect(postSpy.mock.calls.some((c) => String(c[0]).includes('send-email'))).toBe(false);
            expect(localStorage.getItem('authToken')).toBe('chooser-jwt');
            expect(mockNavigate).toHaveBeenCalledWith('/manager-dashboard', { replace: true });
        }, 15000);

        it('Email path calls /mfa/send-email on demand, then verifies with method "email"', async () => {
            const postSpy = vi.spyOn(api, 'post')
                .mockResolvedValueOnce(deferredResponse(['email']) as any)
                .mockResolvedValueOnce(sendEmailResponse as any)
                .mockResolvedValueOnce({ data: { isSuccess: true, data: authPayload } } as any);
            vi.spyOn(api, 'get').mockResolvedValueOnce({
                data: { isSuccess: true, data: { id: 'user-1', firstName: 'Juan', lastName: 'Dela Cruz' } },
            } as any);

            await submitPassword();
            await click('mfa-method-email');

            expect(postSpy).toHaveBeenCalledWith('/api/Auth/mfa/send-email', {
                challengeId: 'chal-456',
                challengeToken: 'chal-token-abc',
            });
            expect(screen.getByTestId('mfa-otp-view')).toBeInTheDocument();
            expect(screen.getByRole('button', { name: /Resend in 60s/i })).toBeDisabled();

            await verifyWith('123456');

            expect(postSpy).toHaveBeenCalledWith('/api/Auth/mfa/verify', {
                challengeId: 'chal-456',
                challengeToken: 'chal-token-abc',
                code: '123456',
                method: 'email',
                rememberDevice: false,
            }, { baseURL: '', withCredentials: true });
            expect(localStorage.getItem('authToken')).toBe('chooser-jwt');
        }, 15000);

        it('switching methods keeps one challenge and sends the email only once', async () => {
            const postSpy = vi.spyOn(api, 'post')
                .mockResolvedValueOnce(deferredResponse(['totp', 'email']) as any)
                .mockResolvedValueOnce(sendEmailResponse as any);

            await submitPassword();
            await click('mfa-method-totp');
            await click('mfa-switch-method');
            expect(screen.getByTestId('mfa-method-chooser')).toBeInTheDocument();

            await click('mfa-method-email');
            expect(screen.getByRole('button', { name: /Resend in 60s/i })).toBeInTheDocument();

            await click('mfa-switch-method');
            await click('mfa-method-email'); // already dispatched: must not call send-email again
            await click('mfa-switch-method');
            await click('mfa-method-totp');

            const sendCalls = postSpy.mock.calls.filter((c) => String(c[0]).includes('send-email'));
            expect(sendCalls).toHaveLength(1);
            expect(screen.getByTestId('mfa-totp-notice')).toBeInTheDocument();
        }, 15000);

        it('MFA_TOTP_ALREADY_USED keeps the authenticator view with the server message', async () => {
            vi.spyOn(api, 'post')
                .mockResolvedValueOnce(deferredResponse(['totp', 'email']) as any)
                .mockRejectedValueOnce({
                    response: {
                        status: 400,
                        headers: {},
                        data: {
                            isSuccess: false,
                            code: 'MFA_TOTP_ALREADY_USED',
                            message: 'This code was already used. Wait for the next code.',
                        },
                    },
                });

            await submitPassword();
            await click('mfa-method-totp');
            await verifyWith('111111');

            expect(screen.getByTestId('mfa-totp-notice')).toBeInTheDocument();
            expect(screen.getByRole('alert')).toHaveTextContent('already used');
            expect(screen.getByLabelText(/Verification Code/i)).toHaveValue('');
        }, 15000);
    });



    describe('Passive session liveness (revocation auto-logout)', () => {
        const revoked = {
            response: {
                status: 401,
                data: { code: 'SESSION_REVOKED', message: 'This session has been revoked or ended. Please log in again.' },
            },
        };
        const isPassive = (cfg: any) => cfg?.headers?.['X-Passive-Poll'] === 'true';
        const passiveCalls = (spy: { mock: { calls: any[][] } }) =>
            spy.mock.calls.filter((c) => isPassive(c[1]));

        // The mount-time activity ping resolves; only passive polls are rejected.
        function mockGet(passiveResult: () => Promise<any>) {
            return vi.spyOn(axios, 'get').mockImplementation(((_url: string, cfg: any) =>
                isPassive(cfg) ? passiveResult() : Promise.resolve({ data: {} })) as any);
        }

        async function advance(ms: number) {
            await act(async () => {
                await vi.advanceTimersByTimeAsync(ms);
            });
        }

        afterEach(() => {
            Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
            Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
        });

        it('EC-01: detects 401 SESSION_REVOKED within 5s on an idle visible tab, shows the countdown, then logs out with reason=session_revoked', async () => {
            const getSpy = mockGet(() => Promise.reject(revoked));
            render(<SessionTimeoutWatcher />);

            await advance(5000);

            expect(passiveCalls(getSpy)).toHaveLength(1);
            expect(passiveCalls(getSpy)[0][1]).toEqual({
                headers: { 'X-Heartbeat': 'true', 'X-Passive-Poll': 'true', 'X-Check-Login-Alert': 'true' },
            });
            expect(screen.getByTestId('session-superseded-modal')).toBeInTheDocument();
            expect(screen.getByText('Session Revoked')).toBeInTheDocument();
            expect(screen.getByTestId('session-superseded-countdown')).toHaveTextContent(
                `${SESSION_SUPERSEDED_COUNTDOWN_SECONDS}s`
            );
            expect(screen.getByTestId('session-superseded-progress')).toHaveAttribute(
                'aria-valuenow',
                String(SESSION_SUPERSEDED_COUNTDOWN_SECONDS)
            );
            expect(localStorage.getItem('authToken')).toBe('test-access-token');

            for (let i = 0; i < SESSION_SUPERSEDED_COUNTDOWN_SECONDS; i++) {
                await advance(1000);
            }

            expect(localStorage.getItem('authToken')).toBeNull();
            expect(window.location.href).toBe(
                'https://login.example.com?action=logout&reason=session_revoked&system=stars'
            );
        }, 15000);

        it('EC-03: "Log Out Now" during the revoked countdown logs out immediately with reason=session_revoked', async () => {
            mockGet(() => Promise.reject(revoked));
            render(<SessionTimeoutWatcher />);
            await advance(5000);

            fireEvent.click(screen.getByRole('button', { name: /Log Out Now/i }));

            expect(localStorage.getItem('authToken')).toBeNull();
            expect(window.location.href).toBe(
                'https://login.example.com?action=logout&reason=session_revoked&system=stars'
            );
        }, 15000);

        it('EC-09: passive polling and heartbeat refresh stop once the countdown modal is open', async () => {
            const getSpy = mockGet(() => Promise.reject(revoked));
            const postSpy = vi.spyOn(axios, 'post').mockResolvedValue({ data: {} });
            render(<SessionTimeoutWatcher />);
            await advance(5000);
            expect(screen.getByTestId('session-superseded-modal')).toBeInTheDocument();

            // Most of the 10s countdown elapses: no extra requests.
            for (let i = 0; i < 4; i++) {
                await advance(1000);
            }

            expect(passiveCalls(getSpy)).toHaveLength(1);
            expect(postSpy).not.toHaveBeenCalled();
        }, 15000);

        it('EC-04: a hidden tab emits 0 passive requests; returning to visible checks immediately', async () => {
            Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
            const getSpy = mockGet(() => Promise.reject(revoked));
            render(<SessionTimeoutWatcher />);

            await advance(30_000);
            expect(passiveCalls(getSpy)).toHaveLength(0);
            expect(screen.queryByTestId('session-superseded-modal')).not.toBeInTheDocument();

            Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
            await act(async () => {
                document.dispatchEvent(new Event('visibilitychange'));
                await Promise.resolve();
            });

            expect(passiveCalls(getSpy)).toHaveLength(1);
            expect(screen.getByText('Session Revoked')).toBeInTheDocument();
        }, 15000);

        it('window focus triggers an immediate passive check, throttled to once per 2s', async () => {
            const getSpy = mockGet(() => Promise.resolve({ data: {} }));
            render(<TestHarness />);
            await advance(100);

            await act(async () => {
                window.dispatchEvent(new Event('focus'));
                window.dispatchEvent(new Event('focus'));
                await Promise.resolve();
            });
            expect(passiveCalls(getSpy)).toHaveLength(1);

            await advance(2100);
            await act(async () => {
                window.dispatchEvent(new Event('focus'));
                await Promise.resolve();
            });
            expect(passiveCalls(getSpy)).toHaveLength(2);
        }, 15000);

        it('EC-11: offline skips polling without logging out; the online event resumes immediately', async () => {
            Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
            const getSpy = mockGet(() => Promise.resolve({ data: {} }));
            render(<TestHarness />);

            await advance(20_000);
            expect(passiveCalls(getSpy)).toHaveLength(0);
            expect(localStorage.getItem('authToken')).toBe('test-access-token');

            Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
            await act(async () => {
                window.dispatchEvent(new Event('online'));
                await Promise.resolve();
            });
            expect(passiveCalls(getSpy)).toHaveLength(1);
        }, 15000);

        it('EC-11: a transient 5xx never logs the user out and the next tick retries', async () => {
            const getSpy = mockGet(() => Promise.reject({ response: { status: 503, data: {} } }));
            render(<SessionTimeoutWatcher />);

            await advance(5000);
            await advance(5000);

            expect(passiveCalls(getSpy)).toHaveLength(2);
            expect(screen.queryByTestId('session-superseded-modal')).not.toBeInTheDocument();
            expect(localStorage.getItem('authToken')).toBe('test-access-token');
        }, 15000);

        it('does not start a second passive poll while one is still in flight', async () => {
            const getSpy = mockGet(() => new Promise(() => { /* never settles */ }));
            render(<TestHarness />);

            await advance(30_000);

            expect(passiveCalls(getSpy)).toHaveLength(1);
        }, 15000);

        it('a bare 401 (expired access token) refreshes instead of logging out, and a revoked refresh opens the countdown', async () => {
            mockGet(() => Promise.reject({ response: { status: 401, data: {} } }));
            const postSpy = vi.spyOn(axios, 'post').mockRejectedValue(revoked);
            render(<SessionTimeoutWatcher />);

            await advance(5000);

            expect(postSpy).toHaveBeenCalledWith(
                '/api/Auth/refresh-token',
                { refreshToken: 'test-refresh-token' },
                { headers: { 'X-Heartbeat': 'true' } }
            );
            expect(screen.getByText('Session Revoked')).toBeInTheDocument();
            expect(localStorage.getItem('authToken')).toBe('test-access-token');
        }, 15000);

        it('does not poll while logged out or on a public route (EC-10)', async () => {
            const getSpy = mockGet(() => Promise.reject(revoked));
            Object.defineProperty(window, 'location', {
                configurable: true,
                writable: true,
                value: { href: 'http://localhost/login', pathname: '/login' },
            });
            render(<SessionTimeoutWatcher />);

            await advance(30_000);

            expect(getSpy).not.toHaveBeenCalled();
            expect(screen.queryByTestId('session-superseded-modal')).not.toBeInTheDocument();
        }, 15000);

        it('EC-05: Axios 401 interceptor shows the countdown when /refresh-token reports SESSION_REVOKED instead of hard-redirecting', async () => {
            await import('../main');
            vi.spyOn(axios, 'get').mockResolvedValue({ data: {} });
            vi.spyOn(axios, 'post').mockRejectedValue(revoked);
            const handlers = (axios.interceptors.response as any).handlers as Array<{
                rejected?: (err: any) => Promise<any>;
            }>;
            const rejectedHandler = handlers[handlers.length - 1]?.rejected;
            render(<SessionTimeoutWatcher />);

            await act(async () => {
                await expect(
                    rejectedHandler!({
                        config: { headers: {} },
                        response: { status: 401, data: {} },
                    })
                ).rejects.toBeDefined();
            });

            expect(screen.getByTestId('session-superseded-modal')).toBeInTheDocument();
            expect(screen.getByText('Session Revoked')).toBeInTheDocument();
            expect(localStorage.getItem('authToken')).toBe('test-access-token');
            expect(window.location.href).toBe('http://localhost/system-admin');
        }, 45000);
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
