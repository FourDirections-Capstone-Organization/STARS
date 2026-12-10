import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import VerifyEmail from '../Pages/email_verification_page/email_verification_page';
import api from '../api';
import {
    getTabAuthItem,
    isolateTabFromSharedSession,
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

    it('"Continue to Login" opens the login form, not the dashboard of MGR001 signed in on another tab', async () => {
        signInManagerOnAnotherTab();
        mockedApi.post.mockResolvedValueOnce({
            data: { isSuccess: true, data: true, message: 'Account verified successfully. Your login credentials have been sent to your email.' },
        });

        render(
            <MemoryRouter initialEntries={['/verify-email?token=abc123']}>
                <Routes>
                    <Route path="/verify-email" element={<VerifyEmail />} />
                    <Route path="/" element={<RootStandIn />} />
                </Routes>
            </MemoryRouter>
        );

        const continueButton = await screen.findByRole('button', { name: /continue to login/i });
        fireEvent.click(continueButton);

        await waitFor(() => expect(screen.getByText('Login form')).toBeInTheDocument());
        expect(screen.queryByText(/Dashboard of MGR001/)).not.toBeInTheDocument();
        // MGR001 stays signed in on their own tab
        expect(localStorage.getItem('authToken')).toBe('mgr-token');
    });
});
