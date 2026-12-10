import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter, Routes, Route, Navigate, Outlet } from 'react-router-dom'
import './global.css'
import './components/ui/DataTable.css'
import '@tabler/icons-webfont/dist/tabler-icons.min.css'
import axios from 'axios'

axios.defaults.baseURL = import.meta.env.VITE_API_URL || 'https://stars-h8bgfbhghzbdc9fd.southeastasia-01.azurewebsites.net';

axios.interceptors.request.use((config) => {
    const token = getTabAuthItem('authToken');
    if (token) {
        config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
});

let isRefreshing = false;
let failedQueue: Array<{
    resolve: (value: any) => void;
    reject: (reason?: any) => void;
}> = [];

const processQueue = (error: any, token: string | null = null) => {
    failedQueue.forEach(({ resolve, reject }) => {
        if (error) reject(error);
        else resolve(token);
    });
    failedQueue = [];
};

axios.interceptors.response.use(
    (response) => response,
    async (error) => {
        const originalRequest = error.config;

        // Don't retry or handle errors from heartbeat refresh requests
        if (originalRequest.headers?.['X-Heartbeat']) {
            return Promise.reject(error);
        }

        // Note: a backend SESSION_TIMEOUT (inactivity) is NOT fatal here — the
        // refresh token is valid for 7 days and refresh resets LastActivityAt,
        // so an active user is recovered by the normal refresh path below.
        // True AFK timeout is enforced by the frontend inactivity timer.

        // Handle deactivated/locked account or session timeout — only for 401 from SessionTimeoutMiddleware
        if (error.response?.status === 401) {
            const msg = error.response?.data?.message ?? '';
            const code = error.response?.data?.code ?? '';
            if (msg.toLowerCase().includes('deactivated') || msg.toLowerCase().includes('locked')) {
                const empNum = getTabAuthItem('employeeId') || '';
                clearAuthStorage();
                appNavigate(`/account_locked?employeeNumber=${encodeURIComponent(empNum)}`);
                return Promise.reject(error);
            }
            if (
                code === 'SESSION_REVOKED' ||
                code === 'SESSION_SUPERSEDED' ||
                code === 'SESSION_TIMEOUT' ||
                code === 'SESSION_EXPIRED' ||
                msg.toLowerCase().includes('session expired')
            ) {
                if (isDeviceLoggedIn()) {
                    notifySessionSuperseded(msg, code || 'SESSION_TIMEOUT');
                }
                return Promise.reject(error);
            }
            if (code === 'SESSION_TERMINATED') {
                if (isDeviceLoggedIn()) {
                    clearAuthStorage();
                    window.location.href = `${getCentralLoginUrl()}?action=logout&reason=session_terminated&system=stars`;
                }
                return Promise.reject(error);
            }
        }

        if (error.response?.status !== 401 || originalRequest._retry) {
            return Promise.reject(error);
        }

        const refreshToken = getTabAuthItem('refreshToken');
        if (!refreshToken) {
            clearAuthStorage();
            window.location.href = `${getCentralLoginUrl()}?action=logout&reason=session_expired&system=stars`;
            return Promise.reject(error);
        }

        if (isRefreshing) {
            return new Promise((resolve, reject) => {
                failedQueue.push({ resolve, reject });
            }).then((token) => {
                originalRequest.headers.Authorization = `Bearer ${token}`;
                return axios(originalRequest);
            });
        }

        originalRequest._retry = true;
        isRefreshing = true;

        try {
            const { data: raw } = await axios.post('/api/Auth/refresh-token', {
                refreshToken,
            });

            const d = raw?.data ?? raw;
            const newAccessToken = d.accessToken;
            const newRefreshToken = d.refreshToken;

            setTabAuthItem('authToken', newAccessToken);
            setTabAuthItem('refreshToken', newRefreshToken);

            processQueue(null, newAccessToken);

            originalRequest.headers.Authorization = `Bearer ${newAccessToken}`;
            return axios(originalRequest);
        } catch (refreshError) {
            processQueue(refreshError, null);
            const refreshCode = (refreshError as any)?.response?.data?.code ?? '';
            if (
                (refreshCode === 'SESSION_REVOKED' ||
                    refreshCode === 'SESSION_SUPERSEDED' ||
                    refreshCode === 'SESSION_TIMEOUT' ||
                    refreshCode === 'SESSION_EXPIRED') &&
                isDeviceLoggedIn()
            ) {
                // Show the countdown modal instead of silently hard-redirecting.
                notifySessionSuperseded((refreshError as any)?.response?.data?.message, refreshCode);
                return Promise.reject(refreshError);
            }
            clearAuthStorage();
            window.location.href = `${getCentralLoginUrl()}?action=logout&reason=session_expired&system=stars`;
            return Promise.reject(refreshError);
        } finally {
            isRefreshing = false;
        }
    }
);

import LoginPage from './Pages/login_page/login'
import SystemAdmin_Dashboard from './Pages/SystemAdmin_Dashboard/SystemAdmin_Dashboard'
import ForgotPasswordPage from './Pages/forgotpassword_page/forgotpassword_page'
import ResetPasswordPage from './Pages/resetpassword_page/resetpassword_page'
import OpAdmin_Dashboard from './Pages/OpAdmin_Dashboard/OpAdmin_Dashboard'
import OpEmployee_Dashboard from './Pages/OpEmployee_Dashboard/OpEmployee_Dashboard'
import AccountLocked from './Pages/account_locked/account_locked'
import ProtectedRoute from './components/Auth/ProtectedRoute'
import ChangePassword from './Pages/change_password/change_password'
import EmailVerificationPage from './Pages/email_verification_page/email_verification_page'
import SetPasswordPage from './Pages/set_password_page/set_password_page'
import { ToastProvider } from './components/Toast/Toast'
import AuthSyncWatcher from './components/Auth/AuthSyncWatcher'
import SessionTimeoutWatcher from './components/Auth/SessionTimeoutWatcher'
import { isDeviceLoggedIn, notifySessionSuperseded } from './components/Auth/sessionSuperseded'
import { appNavigate } from './components/Auth/useAppNavigate'
import OnboardingPage from './Pages/onboarding_page/onboarding_page'
import TermsAndConditions, { CURRENT_TERMS_VERSION } from './Pages/terms_and_conditions/TermsAndConditions'
import { bootstrapIncomingAuth, captureRedirectUriFromQuery, clearAuthStorage, getCentralLoginUrl, getDashboardRoute, getTabAuthItem, isolateTabFromSharedSession, setTabAuthItem } from './components/Auth/authRedirect'

// An email verification link is opened for the employee being verified, not for whoever is signed in on
// another tab: detach this tab before anything reads the shared session, so "Continue to Login" shows the
// login form instead of the other account's dashboard.
if (typeof window !== 'undefined' && window.location.pathname.toLowerCase().startsWith('/verify-email')) {
    isolateTabFromSharedSession();
}

// Bootstrap any SSO auth params returned when entering STARS from Speedex Central Portal
const bootstrappedAuth = bootstrapIncomingAuth();
if (
    typeof window !== 'undefined' &&
    bootstrappedAuth.authenticated &&
    bootstrappedAuth.targetRoute &&
    bootstrappedAuth.targetRoute !== '/' &&
    window.location.pathname === '/'
) {
    window.history.replaceState(null, '', bootstrappedAuth.targetRoute);
}

function RootRoute() {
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
    return <LoginPage />;
}

function PasswordChangedGuard() {
    const hasToken = !!getTabAuthItem('authToken');
    if (!hasToken) return <Navigate to="/" replace />;
    const isPasswordChanged = getTabAuthItem('isPasswordChanged') === 'true';
    if (!isPasswordChanged) {
        const employeeId = getTabAuthItem('employeeId');
        if (employeeId === '0000') {
            return <Navigate to="/set-password" replace />;
        }
        return <Navigate to="/onboarding?fresh=true" replace />;
    }
    return <Outlet />;
}

function TermsGuard() {
    const hasToken = !!getTabAuthItem('authToken');
    if (!hasToken) return <Navigate to="/" replace />;
    const hasAcceptedTerms = getTabAuthItem('hasAcceptedTerms') === 'true';
    const termsVersion = getTabAuthItem('termsVersionAccepted');
    if (!hasAcceptedTerms || termsVersion !== CURRENT_TERMS_VERSION) {
        return <Navigate to="/terms-and-conditions" replace />;
    }
    return <Outlet />;
}

ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
        <BrowserRouter>
            <ToastProvider>
                <AuthSyncWatcher />
                <SessionTimeoutWatcher />
                <Routes>
                    {/* Public routes */}
                    <Route path="/" element={<RootRoute />} />
                    <Route path="/forgotpassword_page" element={<ForgotPasswordPage />} />
                    <Route path="/reset-password" element={<ResetPasswordPage />} />
                    <Route path="/account_locked" element={<AccountLocked />} />
                    <Route path="/change-password" element={<ChangePassword />} />
                    <Route path="/set-password" element={<SetPasswordPage />} />
                    <Route path="/verify-email" element={<EmailVerificationPage />} />
                    <Route path="/onboarding" element={<OnboardingPage />} />
                    <Route path="/terms-and-conditions" element={<TermsAndConditions />} />

                    {/* Manager routes */}
                    <Route element={<ProtectedRoute allowedRoles={['Manager']} />}>
                        <Route element={<PasswordChangedGuard />}>
                            <Route element={<TermsGuard />}>
                                <Route path="/SystemAdmin_Dashboard" element={<SystemAdmin_Dashboard />} />
                            </Route>
                        </Route>
                    </Route>

                    {/* Coordinator & Manager routes (Manager has full access per FR-012) */}
                    <Route element={<ProtectedRoute allowedRoles={['Manager', 'Coordinator']} />}>
                        <Route element={<PasswordChangedGuard />}>
                            <Route element={<TermsGuard />}>
                                <Route path="/OpAdmin_Dashboard" element={<OpAdmin_Dashboard />} />
                            </Route>
                        </Route>
                    </Route>

                    {/* Encoder / Dispatcher / Courier / Accountant routes */}
                    <Route element={<ProtectedRoute allowedRoles={['Encoder', 'Dispatcher', 'Courier', 'Accountant']} />}>
                        <Route element={<PasswordChangedGuard />}>
                            <Route element={<TermsGuard />}>
                                <Route path="/OpEmployee_Dashboard" element={<OpEmployee_Dashboard />} />
                            </Route>
                        </Route>
                    </Route>

                    {/* Fallback */}
                    <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
            </ToastProvider>
        </BrowserRouter>
    </React.StrictMode>
)
// Trigger language stats refresh

