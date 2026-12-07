import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import api from '../api';
import Login from '../Pages/login_page/login';
import AccountLocked from '../Pages/account_locked/account_locked';
import {
    ManageEmployeesTab,
    RecentEmployee,
    getTemporaryLockoutSecondsLeft,
    unlockEmployeeAccount,
} from '../Pages/SystemAdmin_Dashboard/SystemAdmin_Dashboard';
import {
    computeLockoutDeadlineMs,
    formatCountdown,
    parseLoginLockout,
    readLoginLockout,
    saveLoginLockout,
} from '../utils/loginLockout';

vi.mock('../components/Auth/authRedirect', () => ({
    performLogout: vi.fn(),
    clearAuthStorage: vi.fn(),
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
    return { ...actual, useNavigate: () => mockNavigate };
});

const LOCKED_MESSAGE =
    'Too many failed login attempts. Your account is temporarily locked for 15 minutes (Tier 1). ' +
    'Please try again in 15m 0s or use Forgot Password.';

function lockedOut429(retryAfterSeconds = 900, tier = 1) {
    return {
        response: {
            status: 429,
            headers: { 'retry-after': String(retryAfterSeconds) },
            data: {
                isSuccess: false,
                code: 'AUTH_LOCKED_OUT',
                message: LOCKED_MESSAGE,
                retryAfterSeconds,
                lockoutTier: tier,
                lockoutEndUtc: new Date(Date.now() + retryAfterSeconds * 1000).toISOString(),
            },
        },
    };
}

function renderLogin() {
    return render(
        <MemoryRouter>
            <Login />
        </MemoryRouter>
    );
}

function typeCredentials(identifier = '0001', password = 'Wrong123!') {
    fireEvent.change(screen.getByLabelText(/Employee ID/i), { target: { value: identifier } });
    fireEvent.change(screen.getByLabelText(/Password/i, { selector: 'input' }), { target: { value: password } });
}

async function submit() {
    await act(async () => {
        fireEvent.click(screen.getByTestId('login-submit'));
        await Promise.resolve();
    });
}

describe('Incremental login lockout: shared helpers', () => {
    it('formatCountdown renders MM:SS and never goes negative', () => {
        expect(formatCountdown(900)).toBe('15:00');
        expect(formatCountdown(61)).toBe('01:01');
        expect(formatCountdown(3600)).toBe('60:00');
        expect(formatCountdown(-5)).toBe('00:00');
    });

    it('computeLockoutDeadlineMs prefers retryAfterSeconds, then lockoutEndUtc, then a 60 s fallback', () => {
        const now = 1_000_000;
        expect(computeLockoutDeadlineMs(900, undefined, now)).toBe(now + 900_000);
        expect(computeLockoutDeadlineMs('30', undefined, now)).toBe(now + 30_000);
        expect(computeLockoutDeadlineMs(undefined, new Date(now + 5_000).toISOString(), now)).toBe(now + 5_000);
        expect(computeLockoutDeadlineMs(undefined, undefined, now)).toBe(now + 60_000);
    });

    it('parseLoginLockout reads AUTH_LOCKED_OUT bodies only', () => {
        const parsed = parseLoginLockout(lockedOut429(1800, 2).response.data);
        expect(parsed).not.toBeNull();
        expect(parsed!.tier).toBe(2);
        expect(parsed!.durationMinutes).toBe(15);
        expect(parseLoginLockout({ code: 'STARS_INVALID_CREDENTIALS', message: 'Invalid credentials.' })).toBeNull();
        expect(parseLoginLockout(undefined)).toBeNull();
    });

    it('sessionStorage persistence is keyed by normalized identifier and drops expired entries', () => {
        sessionStorage.clear();
        saveLoginLockout(' Juan@Speedex.com ', { deadlineMs: Date.now() + 60_000, tier: 1, durationMinutes: 15 });
        expect(readLoginLockout('juan@speedex.com')?.tier).toBe(1);
        expect(readLoginLockout('0002')).toBeNull();

        saveLoginLockout('0003', { deadlineMs: Date.now() - 1, tier: 1, durationMinutes: 15 });
        expect(readLoginLockout('0003')).toBeNull();
        expect(sessionStorage.getItem('starsLoginLockout:0003')).toBeNull();
    });
});

describe('Incremental login lockout: direct STARS login page', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        localStorage.clear();
        sessionStorage.clear();
        mockNavigate.mockReset();
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('shows remaining attempts inline for failures 1-4 without locking the form', async () => {
        vi.spyOn(api, 'post').mockResolvedValueOnce({
            data: { isSuccess: false, code: 'STARS_INVALID_CREDENTIALS', message: 'Invalid credentials. 4 attempt(s) remaining.', remainingAttempts: 4 },
        } as any);

        renderLogin();
        typeCredentials();
        await submit();

        expect(screen.getByText(/4 attempt\(s\) remaining/i)).toBeInTheDocument();
        expect(screen.queryByTestId('login-lockout-banner')).not.toBeInTheDocument();
        expect(screen.getByTestId('login-submit')).not.toBeDisabled();
        expect(mockNavigate).not.toHaveBeenCalled();
    });

    it('429 AUTH_LOCKED_OUT shows the cooldown (no tier), a live MM:SS countdown and Forgot Password, and disables submit', async () => {
        vi.spyOn(api, 'post').mockRejectedValueOnce(lockedOut429(900, 1));

        renderLogin();
        typeCredentials();
        await submit();

        const banner = screen.getByTestId('login-lockout-banner');
        expect(banner).toBeInTheDocument();
        expect(screen.getByTestId('login-lockout-duration')).toHaveTextContent('15 min cooldown');
        expect(banner).not.toHaveTextContent(/tier/i);
        expect(screen.getByTestId('login-lockout-countdown')).toHaveTextContent('15:00');
        expect(within(banner).getByTestId('login-lockout-forgot')).toHaveAttribute('href', '/forgotpassword_page');
        expect(screen.getByTestId('login-submit')).toBeDisabled();
        // Temporary lockouts stay on the login page; no redirect to the permanent account-locked screen.
        expect(mockNavigate).not.toHaveBeenCalled();

        await act(async () => { vi.advanceTimersByTime(5_000); });
        expect(screen.getByTestId('login-lockout-countdown')).toHaveTextContent('14:55');
    });

    it('re-enables the submit button automatically when the countdown reaches 00:00', async () => {
        vi.spyOn(api, 'post').mockRejectedValueOnce(lockedOut429(3, 1));

        renderLogin();
        typeCredentials();
        await submit();
        expect(screen.getByTestId('login-submit')).toBeDisabled();

        await act(async () => { vi.advanceTimersByTime(3_000); });

        expect(screen.queryByTestId('login-lockout-banner')).not.toBeInTheDocument();
        expect(screen.getByTestId('login-submit')).not.toBeDisabled();
        expect(screen.getByText(/temporary lockout has ended/i)).toBeInTheDocument();
        expect(sessionStorage.getItem('starsLoginLockout:0001')).toBeNull();
    });

    it('a blocked form sends no further login requests (zero polling, zero extra attempts)', async () => {
        const postSpy = vi.spyOn(api, 'post').mockRejectedValueOnce(lockedOut429(900, 1));

        renderLogin();
        typeCredentials();
        await submit();
        typeCredentials('0001', 'Another1!');
        await act(async () => {
            fireEvent.submit(screen.getByTestId('login-submit').closest('form')!);
            await Promise.resolve();
        });
        await act(async () => { vi.advanceTimersByTime(60_000); });

        expect(postSpy).toHaveBeenCalledTimes(1);
    });

    it('restores the countdown from sessionStorage for the same identifier and clears it for another one', async () => {
        saveLoginLockout('0001', { deadlineMs: Date.now() + 120_000, tier: 2, durationMinutes: 30 });

        renderLogin();
        fireEvent.change(screen.getByLabelText(/Employee ID/i), { target: { value: '0001' } });
        expect(screen.getByTestId('login-lockout-countdown')).toHaveTextContent('02:00');
        expect(screen.getByTestId('login-lockout-duration')).toHaveTextContent('30 min cooldown');
        expect(screen.getByTestId('login-lockout-banner')).not.toHaveTextContent(/tier/i);

        fireEvent.change(screen.getByLabelText(/Employee ID/i), { target: { value: '0002' } });
        expect(screen.queryByTestId('login-lockout-banner')).not.toBeInTheDocument();
        expect(screen.getByTestId('login-submit')).not.toBeDisabled();
    });

    it('"Already unlocked? Try again" clears the local countdown after a reset or Manager unlock', async () => {
        vi.spyOn(api, 'post').mockRejectedValueOnce(lockedOut429(900, 1));

        renderLogin();
        typeCredentials();
        await submit();
        fireEvent.click(screen.getByRole('button', { name: /Already unlocked\? Try again/i }));

        expect(screen.queryByTestId('login-lockout-banner')).not.toBeInTheDocument();
        expect(screen.getByTestId('login-submit')).not.toBeDisabled();
        expect(sessionStorage.getItem('starsLoginLockout:0001')).toBeNull();
    });

    it('permanent deactivation still navigates to /account_locked', async () => {
        vi.spyOn(api, 'post').mockResolvedValueOnce({
            data: { isSuccess: false, message: 'Account is deactivated. Please contact your administrator.' },
        } as any);

        renderLogin();
        typeCredentials();
        await submit();

        expect(mockNavigate).toHaveBeenCalledWith('/account_locked', expect.objectContaining({
            state: expect.objectContaining({ reason: 'Account is deactivated. Please contact your administrator.' }),
        }));
        expect(screen.queryByTestId('login-lockout-banner')).not.toBeInTheDocument();
    });

    it('legacy permanent failed-login lockout still navigates to /account_locked', async () => {
        const legacy = 'Your account has been locked due to 3 consecutive failed login attempts. Please contact your Manager to reactivate your account.';
        vi.spyOn(api, 'post').mockResolvedValueOnce({ data: { isSuccess: false, message: legacy } } as any);

        renderLogin();
        typeCredentials();
        await submit();

        expect(mockNavigate).toHaveBeenCalledWith('/account_locked', expect.anything());
    });

    it('a generic 429 without AUTH_LOCKED_OUT keeps the rate-limit message and does not lock the form', async () => {
        vi.spyOn(api, 'post').mockRejectedValueOnce({ response: { status: 429, headers: { 'retry-after': '10' }, data: undefined } });

        renderLogin();
        typeCredentials();
        await submit();

        expect(screen.getByText(/Please wait 10 seconds/i)).toBeInTheDocument();
        expect(screen.queryByTestId('login-lockout-banner')).not.toBeInTheDocument();
    });
});

describe('Incremental login lockout: account locked page', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    function renderLocked(state: Record<string, unknown>) {
        return render(
            <MemoryRouter initialEntries={[{ pathname: '/account_locked', state }]}>
                <AccountLocked />
            </MemoryRouter>
        );
    }

    it('temporary lockout context shows a live countdown, then "Return to Login" once expired', async () => {
        renderLocked({ employeeNumber: '0001', employeeName: 'Juan Dela Cruz', code: 'AUTH_LOCKED_OUT', retryAfterSeconds: 2, lockoutTier: 1 });

        expect(screen.getByText('TEMPORARY LOCKOUT')).toBeInTheDocument();
        expect(screen.getByTestId('account-locked-countdown')).toHaveTextContent('00:02');
        expect(screen.getByTestId('account-locked-countdown')).not.toHaveTextContent(/tier/i);
        expect(screen.queryByText(/tier/i)).not.toBeInTheDocument();
        expect(screen.getByRole('link', { name: /Forgot Password/i })).toHaveAttribute('href', '/forgotpassword_page');
        expect(screen.queryByText(/Contact your Manager\./i)).not.toBeInTheDocument();

        await act(async () => { vi.advanceTimersByTime(2_000); });

        expect(screen.queryByTestId('account-locked-countdown')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Return to Login/i })).toBeInTheDocument();
        expect(screen.getByText(/temporary lockout has ended/i)).toBeInTheDocument();
    });

    it('permanent deactivation keeps the Manager reactivation guide and no countdown', () => {
        renderLocked({ employeeNumber: '0001', reason: 'Account is deactivated. Please contact your administrator.' });

        expect(screen.getByText('ACCOUNT LOCKED')).toBeInTheDocument();
        expect(screen.getAllByText('Account Deactivated').length).toBeGreaterThan(0);
        expect(screen.getByText(/Contact your Manager\./i)).toBeInTheDocument();
        expect(screen.queryByTestId('account-locked-countdown')).not.toBeInTheDocument();
    });

    it('no longer hardcodes the "3 consecutive failed login attempts" copy', () => {
        renderLocked({
            employeeNumber: '0001',
            reason: 'Your account has been locked due to 3 consecutive failed login attempts. Please contact your Manager to reactivate your account.',
        });

        expect(screen.getAllByText('Too Many Failed Attempts').length).toBeGreaterThan(0);
        expect(screen.queryByText(/3 consecutive/i)).not.toBeInTheDocument();
        expect(screen.queryByText(/3 failed login attempts/i)).not.toBeInTheDocument();
    });
});

describe('Incremental login lockout: Manager early unlock (System Admin dashboard)', () => {
    const lockedEmployee: RecentEmployee = {
        id: 'user-guid-1',
        employeeNumber: 'EMP-001',
        employeeName: 'John Doe',
        firstName: 'John',
        lastName: 'Doe',
        role: 'Courier',
        contactNumber: '09123456789',
        accountStatus: 'Active',
        lockoutEndUtc: new Date(Date.now() + 10 * 60_000).toISOString(),
        lockoutTier: 1,
        isTemporarilyLocked: true,
    };
    const normalEmployee: RecentEmployee = {
        employeeNumber: 'EMP-002',
        employeeName: 'Jane Smith',
        role: 'Encoder',
        contactNumber: '09987654321',
        accountStatus: 'Active',
        lockoutEndUtc: null,
    };

    afterEach(() => { vi.restoreAllMocks(); });

    function renderTab(onUnlockEmployee = vi.fn()) {
        render(
            <ManageEmployeesTab
                employees={[lockedEmployee, normalEmployee]}
                loading={false}
                onSelectEmployee={vi.fn()}
                onAddEmployee={vi.fn()}
                empPage={1}
                empTotalPages={1}
                onEmpPageChange={vi.fn()}
                onEditEmployee={vi.fn()}
                onArchiveEmployee={vi.fn()}
                onViewEmployee={vi.fn()}
                onUnlockEmployee={onUnlockEmployee}
            />
        );
        return onUnlockEmployee;
    }

    it('getTemporaryLockoutSecondsLeft treats missing, past and zone-less timestamps correctly', () => {
        const now = Date.UTC(2026, 11, 7, 10, 0, 0);
        expect(getTemporaryLockoutSecondsLeft({ lockoutEndUtc: null }, now)).toBe(0);
        expect(getTemporaryLockoutSecondsLeft({ lockoutEndUtc: '2026-12-07T09:59:00Z' }, now)).toBe(0);
        expect(getTemporaryLockoutSecondsLeft({ lockoutEndUtc: '2026-12-07T10:15:00Z' }, now)).toBe(900);
        // No zone designator: still read as UTC, never as local time.
        expect(getTemporaryLockoutSecondsLeft({ lockoutEndUtc: '2026-12-07T10:15:00' }, now)).toBe(900);
    });

    it('shows a "Temporarily Locked (Xm left)" badge only on locked rows', () => {
        renderTab();
        const badges = screen.getAllByTestId('temporary-lock-badge');
        expect(badges).toHaveLength(1);
        expect(badges[0]).toHaveTextContent(/Temporarily Locked \((10|9)m left\)/);
    });

    it('offers "Unlock Account" only for the locked row and calls onUnlockEmployee', () => {
        const onUnlock = renderTab();
        const rows = screen.getAllByRole('row').filter(r => within(r).queryByText(/EMP-00/));

        const lockedRow = rows.find(r => within(r).queryByText('EMP-001'))!;
        fireEvent.click(within(lockedRow).getByTitle('Actions'));
        fireEvent.click(screen.getByText('Unlock Account'));
        expect(onUnlock).toHaveBeenCalledWith(expect.objectContaining({ employeeNumber: 'EMP-001' }));

        const normalRow = rows.find(r => within(r).queryByText('EMP-002'))!;
        fireEvent.click(within(normalRow).getByTitle('Actions'));
        expect(screen.queryByText('Unlock Account')).not.toBeInTheDocument();
    });

    it('unlockEmployeeAccount calls PATCH /api/User/{id}/unlock', async () => {
        const patchSpy = vi.spyOn(api, 'patch').mockResolvedValueOnce({ data: { isSuccess: true, data: true } } as any);
        await unlockEmployeeAccount(lockedEmployee);
        expect(patchSpy).toHaveBeenCalledWith('/api/User/user-guid-1/unlock');
    });

    it('unlockEmployeeAccount resolves the id from the employee number when missing', async () => {
        vi.spyOn(api, 'get').mockResolvedValueOnce({ data: { isSuccess: true, data: { id: 'user-guid-2' } } } as any);
        const patchSpy = vi.spyOn(api, 'patch').mockResolvedValueOnce({ data: { isSuccess: true } } as any);
        await unlockEmployeeAccount({ employeeNumber: 'EMP-002' });
        expect(patchSpy).toHaveBeenCalledWith('/api/User/user-guid-2/unlock');
    });

    it('unlockEmployeeAccount surfaces a backend refusal', async () => {
        vi.spyOn(api, 'patch').mockResolvedValueOnce({
            data: { isSuccess: false, message: 'User is deactivated. Activate the account to restore access.' },
        } as any);
        await expect(unlockEmployeeAccount(lockedEmployee)).rejects.toThrow(/deactivated/);
    });
});
