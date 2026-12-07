import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, Routes, Route, Navigate } from 'react-router-dom';
import {
    bootstrapIncomingAuth,
    captureRedirectUriFromQuery,
    getDashboardRoute,
    getTabAuthItem,
    clearAuthStorage,
} from '../components/Auth/authRedirect';

const LoginStub = vi.fn(() => <div data-testid="stars-login-page">STARS Login</div>);

function TestRootRoute() {
    const redirectParam = captureRedirectUriFromQuery();
    if (!redirectParam) {
        const token = getTabAuthItem('authToken');
        const role = getTabAuthItem('userRole') || getTabAuthItem('role') || '';
        if (token && role) {
            const target = getDashboardRoute(role);
            if (target && target !== '/') {
                return <Navigate to={target} replace />;
            }
        }
    }
    return <LoginStub />;
}

describe('Speedex One Login SSO Root Route Redirect', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        clearAuthStorage();
        sessionStorage.clear();
        localStorage.clear();
        window.history.replaceState(null, '', '/');
    });

    it('proceeds directly to role dashboard without rendering STARS login page when SSO params are present', () => {
        window.history.replaceState(null, '', '/?token=sso-jwt-token&role=Manager&employeeId=MGR001');
        const result = bootstrapIncomingAuth();
        expect(result.authenticated).toBe(true);
        expect(result.targetRoute).toBe('/SystemAdmin_Dashboard');

        if (result.authenticated && result.targetRoute && result.targetRoute !== '/' && window.location.pathname === '/') {
            window.history.replaceState(null, '', result.targetRoute);
        }
        expect(window.location.pathname).toBe('/SystemAdmin_Dashboard');

        render(
            <MemoryRouter initialEntries={[window.location.pathname]}>
                <Routes>
                    <Route path="/" element={<TestRootRoute />} />
                    <Route path="/SystemAdmin_Dashboard" element={<div data-testid="manager-dashboard">Manager Dashboard</div>} />
                </Routes>
            </MemoryRouter>
        );

        expect(screen.getByTestId('manager-dashboard')).toBeInTheDocument();
        expect(screen.queryByTestId('stars-login-page')).not.toBeInTheDocument();
        expect(LoginStub).not.toHaveBeenCalled();
    });

    it('redirects synchronously from "/" to dashboard when already authenticated without mounting LoginPage', () => {
        window.history.replaceState(null, '', '/?token=sso-jwt-token&role=Coordinator&employeeId=CRD001');
        bootstrapIncomingAuth();

        render(
            <MemoryRouter initialEntries={['/']}>
                <Routes>
                    <Route path="/" element={<TestRootRoute />} />
                    <Route path="/OpAdmin_Dashboard" element={<div data-testid="coordinator-dashboard">Coordinator Dashboard</div>} />
                </Routes>
            </MemoryRouter>
        );

        expect(screen.getByTestId('coordinator-dashboard')).toBeInTheDocument();
        expect(LoginStub).not.toHaveBeenCalled();
    });

    it('proceeds directly to Coordinator (/OpAdmin_Dashboard) and Employee (/OpEmployee_Dashboard) dashboards on SSO entry', () => {
        window.history.replaceState(null, '', '/?token=sso-jwt-coord&role=Coordinator&employeeId=CRD001');
        const coordRes = bootstrapIncomingAuth();
        expect(coordRes.authenticated).toBe(true);
        expect(coordRes.targetRoute).toBe('/OpAdmin_Dashboard');

        window.history.replaceState(null, '', coordRes.targetRoute!);
        const { unmount } = render(
            <MemoryRouter initialEntries={[window.location.pathname]}>
                <Routes>
                    <Route path="/" element={<TestRootRoute />} />
                    <Route path="/OpAdmin_Dashboard" element={<div data-testid="coordinator-dashboard">Coordinator Dashboard</div>} />
                </Routes>
            </MemoryRouter>
        );
        expect(screen.getByTestId('coordinator-dashboard')).toBeInTheDocument();
        expect(LoginStub).not.toHaveBeenCalled();
        unmount();

        for (const empRole of ['Encoder', 'Dispatcher', 'Courier', 'Accountant']) {
            clearAuthStorage();
            window.history.replaceState(null, '', `/?token=sso-jwt-emp&role=${empRole}&employeeId=EMP001`);
            const empRes = bootstrapIncomingAuth();
            expect(empRes.authenticated).toBe(true);
            expect(empRes.targetRoute).toBe('/OpEmployee_Dashboard');

            window.history.replaceState(null, '', empRes.targetRoute!);
            const { unmount: unmountEmp } = render(
                <MemoryRouter initialEntries={[window.location.pathname]}>
                    <Routes>
                        <Route path="/" element={<TestRootRoute />} />
                        <Route path="/OpEmployee_Dashboard" element={<div data-testid="employee-dashboard">Employee Dashboard</div>} />
                    </Routes>
                </MemoryRouter>
            );
            expect(screen.getByTestId('employee-dashboard')).toBeInTheDocument();
            expect(LoginStub).not.toHaveBeenCalled();
            unmountEmp();
        }
    });

    it('renders STARS login page when unauthenticated', () => {
        render(
            <MemoryRouter initialEntries={['/']}>
                <Routes>
                    <Route path="/" element={<TestRootRoute />} />
                    <Route path="/SystemAdmin_Dashboard" element={<div data-testid="manager-dashboard">Manager Dashboard</div>} />
                </Routes>
            </MemoryRouter>
        );

        expect(screen.getByTestId('stars-login-page')).toBeInTheDocument();
        expect(LoginStub).toHaveBeenCalledTimes(1);
    });
});
