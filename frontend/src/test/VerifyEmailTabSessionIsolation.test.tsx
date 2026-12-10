import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import VerifyEmail from '../Pages/email_verification_page/email_verification_page';
import api from '../api';
import {
    getCentralLoginUrl,
    getTabAuthItem,
    isolateTabFromSharedSession,
    isValidRedirectUrl,
    setTabAuthItem,
} from '../components/Auth/authRedirect';

vi.mock('../api', () => ({
    default: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn() },
}));

const mockedApi = api as unknown as { post: ReturnType<typeof vi.fn> };

/** Mirrors main.tsx RootRoute: a tab with a token is sent to its dashboard, otherwise sees the login form. */
function RootStandIn() {
    const token = getTabAuthItem('authToken');
    const role = getTabAuthItem('userRole');
    return token && role ? <div>Dashboard of {getTabAuthItem('employeeId')}</div> : <div>Login form</div>;
}

/** A Manager (MGR001) signed in on another tab: their session is shared through localStorage. */
function signInManagerOnAnotherTab() {
    localStorage.setItem('authToken', 'mgr-token');
    localStorage.setItem('userRole', 'Manager');
    localStorage.setItem('employeeId', 'MGR001');
}

describe('Email verification tab does not adopt another tab\'s session', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
        sessionStorage.clear();
    });

    it('a fresh tab still adopts the shared session by default (existing SSO / duplicate-tab behaviour)', () => {
        signInManagerOnAnotherTab();

        expect(getTabAuthItem('authToken')).toBe('mgr-token');
    });

    it('an isolated tab ignores the shared session but other tabs keep it', () => {
        signInManagerOnAnotherTab();

        isolateTabFromSharedSession();

        expect(getTabAuthItem('authToken')).toBeNull();
        expect(getTabAuthItem('employeeId')).toBeNull();
        expect(localStorage.getItem('authToken')).toBe('mgr-token');
    });

    it('drops a session this tab had already copied from another tab', () => {
        signInManagerOnAnotherTab();
        getTabAuthItem('authToken'); // snapshots MGR001 into this tab

        isolateTabFromSharedSession();

        expect(sessionStorage.getItem('authToken')).toBeNull();
        expect(getTabAuthItem('authToken')).toBeNull();
    });

    it('signing in on the isolated tab gives it its own session and ends the isolation', () => {
        signInManagerOnAnotherTab();
        isolateTabFromSharedSession();

        setTabAuthItem('authToken', 'new-employee-token');
        setTabAuthItem('employeeId', 'EMP-0420');

        expect(getTabAuthItem('authToken')).toBe('new-employee-token');
        expect(getTabAuthItem('employeeId')).toBe('EMP-0420');
        expect(sessionStorage.getItem('stars_tab_isolated')).toBeNull();
    });

});

describe('Email verification page sends users to the Unified Login Portal', () => {
    const PORTAL_LOGIN = 'https://speedex-system.vercel.app/login';

    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
        sessionStorage.clear();
        document.head.querySelectorAll('link[rel="preconnect"]').forEach(l => l.remove());
        vi.stubEnv('VITE_CENTRAL_LOGIN_URL', PORTAL_LOGIN);
    });

    afterEach(() => {
        vi.unstubAllEnvs();
    });

    function renderVerifyPage(path = '/verify-email?token=abc123') {
        return render(
            <MemoryRouter initialEntries={[path]}>
                <Routes>
                    <Route path="/verify-email" element={<VerifyEmail />} />
                    <Route path="/" element={<RootStandIn />} />
                </Routes>
            </MemoryRouter>
        );
    }

    const preconnectLinks = () => document.head.querySelectorAll('link[rel="preconnect"][href="https://speedex-system.vercel.app"]');

    it.each([
        ['first-time onboarding', 'Account verified successfully. Your login credentials have been sent to your email.'],
        ['email-change re-verification', 'Account verified successfully. You may now log in.'],
    ])('"Continue to Login" links to the portal after %s, not STARS "/" or the dashboard of MGR001', async (_label, message) => {
        signInManagerOnAnotherTab();
        mockedApi.post.mockResolvedValueOnce({ data: { isSuccess: true, data: true, message } });

        renderVerifyPage();

        const continueLink = await screen.findByRole('link', { name: /continue to login/i });
        expect(continueLink).toHaveAttribute('href', PORTAL_LOGIN);
        expect(getCentralLoginUrl()).toBe(PORTAL_LOGIN);
        expect(screen.queryByRole('button', { name: /continue to login/i })).not.toBeInTheDocument();
        expect(screen.queryByText(/Dashboard of MGR001/)).not.toBeInTheDocument();
        // This tab stays isolated and MGR001 stays signed in on their own tab
        expect(getTabAuthItem('authToken')).toBeNull();
        expect(localStorage.getItem('authToken')).toBe('mgr-token');
        expect(mockedApi.post).toHaveBeenCalledTimes(1);
        expect(mockedApi.post).toHaveBeenCalledWith('/api/email-verification/verify', { token: 'abc123' });
    });

    it('"Back to Login" on a failed verification links to the portal and the resend form still works', async () => {
        mockedApi.post
            .mockRejectedValueOnce({ response: { data: { message: 'Verification link has expired.' } } })
            .mockResolvedValueOnce({ data: { isSuccess: true } });

        renderVerifyPage();

        const backLink = await screen.findByRole('link', { name: /back to login/i });
        expect(backLink).toHaveAttribute('href', PORTAL_LOGIN);
        expect(screen.getByText('Verification link has expired.')).toBeInTheDocument();

        fireEvent.change(screen.getByPlaceholderText(/employee@company.com/i), { target: { value: 'EMP-0420' } });
        fireEvent.click(screen.getByRole('button', { name: 'Resend' }));
        await waitFor(() => expect(mockedApi.post).toHaveBeenLastCalledWith(
            '/api/email-verification/resend',
            { identifier: 'EMP-0420', employeeID: 'EMP-0420', email: undefined },
        ));
    });

    it('"Back to Login" links to the portal when the link has no token, without calling the API', async () => {
        renderVerifyPage('/verify-email');

        const backLink = await screen.findByRole('link', { name: /back to login/i });
        expect(backLink).toHaveAttribute('href', PORTAL_LOGIN);
        expect(mockedApi.post).not.toHaveBeenCalled();
    });

    it('adds one preconnect hint for the portal origin and removes it on unmount', async () => {
        mockedApi.post.mockResolvedValueOnce({ data: { isSuccess: true, data: true, message: 'Account verified successfully.' } });

        const { unmount } = renderVerifyPage();
        await screen.findByRole('link', { name: /continue to login/i });

        expect(preconnectLinks()).toHaveLength(1);
        unmount();
        expect(preconnectLinks()).toHaveLength(0);
    });

    it('does not duplicate a preconnect hint that already exists', async () => {
        const existing = document.createElement('link');
        existing.rel = 'preconnect';
        existing.href = 'https://speedex-system.vercel.app';
        document.head.appendChild(existing);
        mockedApi.post.mockResolvedValueOnce({ data: { isSuccess: true, data: true, message: 'Account verified successfully.' } });

        const { unmount } = renderVerifyPage();
        await screen.findByRole('link', { name: /continue to login/i });

        expect(preconnectLinks()).toHaveLength(1);
        unmount();
        // The hint this page did not add is left in place
        expect(preconnectLinks()).toHaveLength(1);
    });

    it.each(['javascript:alert(1)', 'https://evil.example.com/login'])(
        'ignores an untrusted VITE_CENTRAL_LOGIN_URL (%s) and falls back to an allowed login URL',
        (untrusted) => {
            vi.stubEnv('VITE_CENTRAL_LOGIN_URL', untrusted);

            const url = getCentralLoginUrl();

            expect(url).not.toContain('evil');
            expect(url).not.toMatch(/^javascript:/i);
            expect(isValidRedirectUrl(url)).toBe(true);
        },
    );

    it('ignores an untrusted redirect_uri and keeps the configured portal URL', () => {
        sessionStorage.setItem('speedex_redirect_uri', 'https://evil.example.com/portal');

        expect(getCentralLoginUrl()).toBe(PORTAL_LOGIN);
    });
});
