import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Package, User, Lock, Eye, EyeOff, AlertCircle, CheckCircle, Loader2, ShieldCheck, Clock, ArrowLeft } from 'lucide-react';
import { useToast } from '../../components/Toast/Toast';
import api from '../../api';
import SpeedexLogo from '../../assets/SpeedexLogo.jpg';
import { captureRedirectUriFromQuery, getStoredRedirectUri, redirectToExternalPortal, bootstrapIncomingAuth, normalizeRole, dashboardRoutes, getDashboardRoute, getPublicWebsiteUrl } from '../../components/Auth/authRedirect';
import { clearVoluntaryLogout } from '../../components/Auth/sessionSuperseded';
import { cleanEmail } from '../../utils/emailHelper';
import './login.css';

/* ── Types ── */
type StatusType = 'success' | 'error' | 'info' | '';

type UserRole =
    | 'Manager'
    | 'Coordinator'
    | 'Dispatcher'
    | 'Encoder'
    | 'Courier'
    | 'Accountant';

interface LoginResponse {
    accessToken: string;
    role: UserRole;
    employeeName: string;
    employeeNumber: string;
    message?: string;
    isPasswordChanged: boolean;
    hasAcceptedTerms?: boolean;
    termsVersionAccepted?: string;
}

interface PendingApprovalState {
    requestId: string;
    approvalToken: string;
    expiresAt: string;
    deadlineMs: number;
}

const APPROVAL_STATUS_POLL_MS = 2000;

function computeApprovalDeadlineMs(remainingSeconds?: number | null, expiresAt?: string | null): number {
    if (typeof remainingSeconds === 'number' && Number.isFinite(remainingSeconds) && remainingSeconds >= 0) {
        return Date.now() + remainingSeconds * 1000;
    }
    if (expiresAt) {
        const parsed = new Date(expiresAt).getTime();
        if (Number.isFinite(parsed)) return parsed;
    }
    return Date.now() + 120_000;
}

/* ══════════════════════════════════════════
   LOGIN PAGE
══════════════════════════════════════════ */
export default function Login() {
    const navigate = useNavigate();
    const { success } = useToast();

    const [employeeId, setEmployeeId] = useState('');
    const [password, setPassword] = useState('');
    const [statusMessage, setStatusMessage] = useState('');
    const [statusType, setStatusType] = useState<StatusType>('');
    const [showPassword, setShowPassword] = useState(false);
    const [isLoading, setIsLoading] = useState(false);
    const [mounted, setMounted] = useState(false);
    const [employeeIdError, setEmployeeIdError] = useState('');
    const [passwordError, setPasswordError] = useState('');
    const [pendingVerification, setPendingVerification] = useState(false);
    const [resending, setResending] = useState(false);
    const [resendCooldown, setResendCooldown] = useState(0);
    const [approvalState, setApprovalState] = useState<PendingApprovalState | null>(null);
    const [approvalSecondsLeft, setApprovalSecondsLeft] = useState(0);
    const approvalDeadlineRef = useRef<number>(0);

    useEffect(() => {
        if (resendCooldown <= 0) return;
        const interval = setInterval(() => {
            setResendCooldown(prev => Math.max(0, prev - 1));
        }, 1000);
        return () => clearInterval(interval);
    }, [resendCooldown]);

    useEffect(() => { setMounted(true); }, []);

    useEffect(() => {
        // 1. Incoming SSO Handshake (From Speedex Portal into STARS):
        // Check if authentication credentials are present in the URL (search or hash)
        const bootstrapped = bootstrapIncomingAuth();
        if (bootstrapped.authenticated) {
            const target = bootstrapped.targetRoute || getDashboardRoute(bootstrapped.role);
            if (target) {
                navigate(target, { replace: true });
                return;
            }
        }

        // 2. Check if a redirect_uri is specified in query parameters
        const redirectParam = captureRedirectUriFromQuery();

        const params = new URLSearchParams(window.location.search || '');
        const hashParams = new URLSearchParams((window.location.hash || '').replace(/^#/, ''));
        const urlApprovalRequestId = params.get('approvalRequestId') || hashParams.get('approvalRequestId');
        const urlApprovalToken = params.get('approvalToken') || hashParams.get('approvalToken');
        const urlApprovalExpiresAt = params.get('approvalExpiresAt') || hashParams.get('approvalExpiresAt');
        if (urlApprovalRequestId && urlApprovalToken) {
            const deadlineMs = computeApprovalDeadlineMs(null, urlApprovalExpiresAt);
            approvalDeadlineRef.current = deadlineMs;
            setApprovalState({
                requestId: urlApprovalRequestId,
                approvalToken: urlApprovalToken,
                expiresAt: urlApprovalExpiresAt || new Date(deadlineMs).toISOString(),
                deadlineMs,
            });
            return;
        }

        if (params.get('reason') === 'inactivity') {
            updateStatus('You were logged out due to 15 minutes of inactivity.', 'info');
        }

        // If redirect_uri is specified, stay on login page to authenticate
        if (redirectParam) {
            return;
        }

        // 3. Fallback & Protected Routes:
        // If no redirect_uri and valid token already exists in localStorage, automatically direct to dashboard
        const storedToken = localStorage.getItem('authToken');
        const storedRole = localStorage.getItem('userRole') || localStorage.getItem('role');
        if (storedToken && storedRole) {
            const target = getDashboardRoute(storedRole);
            if (target && target !== '/') {
                navigate(target, { replace: true });
                return;
            }
        }
    }, [navigate]);

    const updateStatus = useCallback((message: string, type: StatusType) => {
        setStatusMessage(message);
        setStatusType(type);
    }, []);

    const completeLogin = useCallback(async (d: any) => {
        const roleMap: Record<number, string> = { 0: 'Manager', 1: 'Coordinator', 2: 'Dispatcher', 3: 'Encoder', 4: 'Courier', 5: 'Accountant' };
        const roleStr = roleMap[d.role] ?? d.role?.toString?.() ?? '';
        const normalizedRole = normalizeRole(roleStr);

        if (!normalizedRole) {
            updateStatus(`Unknown role: "${roleStr}". Contact your administrator.`, 'error');
            return;
        }

        clearVoluntaryLogout();
        localStorage.setItem('authToken', d.accessToken);
        if (d.refreshToken) {
            localStorage.setItem('refreshToken', d.refreshToken);
        }
        localStorage.setItem('userRole', normalizedRole);
        localStorage.setItem('role', normalizedRole);
        localStorage.setItem('employeeId', d.employeeNumber ?? employeeId.trim());
        localStorage.setItem('isPasswordChanged', (d.isPasswordChanged ?? false).toString());
        localStorage.setItem('hasAcceptedTerms', (d.hasAcceptedTerms ?? false).toString());
        localStorage.setItem('termsVersionAccepted', d.termsVersionAccepted ?? '');
        localStorage.setItem('email', d.email ?? '');
        if (d.allowedSystems) {
            localStorage.setItem('allowedSystems', d.allowedSystems);
        }

        // Fetch full profile to populate localStorage
        try {
            let me: any = null;
            try {
                const meRes = await api.get<any>('/api/Auth/me');
                me = meRes.data?.data ?? meRes.data;
            } catch {
                const empNum = d.employeeNumber ?? employeeId.trim();
                if (empNum) {
                    const userRes = await api.get<any>(`/api/User/employee-number/${encodeURIComponent(empNum)}`);
                    me = userRes.data?.data ?? userRes.data;
                }
            }
            if (me) {
                const uId = me.id ?? me.userId ?? me.Id ?? d.id ?? d.userId;
                if (uId) {
                    localStorage.setItem('userId', String(uId));
                    localStorage.setItem('accountId', String(uId));
                }
                const contact = me.contactNumber ?? me.ContactNumber ?? me.phoneNumber ?? me.PhoneNumber ?? me.phone ?? '';
                if (contact) {
                    localStorage.setItem('contactNumber', contact);
                }
                const fn = me.firstName ?? me.FirstName ?? '';
                const mn = me.middleName ?? me.MiddleName ?? '';
                const ln = me.lastName ?? me.LastName ?? '';
                const sx = me.suffix ?? me.Suffix ?? '';
                if (fn) localStorage.setItem('firstName', fn);
                if (mn) localStorage.setItem('middleName', mn);
                if (ln) localStorage.setItem('lastName', ln);
                if (sx) localStorage.setItem('suffix', sx);
                const fullName = [fn, mn, ln, sx]
                    .filter(Boolean).join(' ');
                localStorage.setItem('employeeName', fullName || d.fullName || me.fullName || d.employeeName || '');
            }
        } catch {
            const fallbackId = d.id ?? d.userId;
            if (fallbackId) {
                localStorage.setItem('userId', String(fallbackId));
                localStorage.setItem('accountId', String(fallbackId));
            }
            localStorage.setItem('employeeName', d.fullName || d.employeeName || '');
        }

        updateStatus('Login successful. Redirecting...', 'success');
        success('Login successful! Welcome back.');

        if (!d.isPasswordChanged) {
            const isSeededSysAdmin = (d.employeeNumber ?? employeeId.trim()) === '0000';
            if (isSeededSysAdmin) {
                navigate('/set-password', { replace: true });
            } else {
                navigate('/onboarding?fresh=true', { replace: true });
            }
            return;
        }

        if (!d.hasAcceptedTerms || d.termsVersionAccepted !== 'v1.0') {
            navigate('/terms-and-conditions', { replace: true });
            return;
        }

        const storedRedirect = getStoredRedirectUri();
        if (storedRedirect) {
            const fullName = localStorage.getItem('employeeName') || d.fullName || d.employeeName || '';
            redirectToExternalPortal(storedRedirect, {
                token: d.accessToken,
                refreshToken: d.refreshToken,
                role: normalizedRole,
                employeeId: d.employeeNumber ?? employeeId.trim(),
                employeeName: fullName,
                allowedSystems: d.allowedSystems,
            });
            return;
        }

        const target = getDashboardRoute(normalizedRole);
        if (target && target !== '/') {
            navigate(target, { replace: true });
        }
    }, [employeeId, navigate, success, updateStatus]);

    const sendCancelBeacon = useCallback((requestId: string, approvalToken: string) => {
        const payload = JSON.stringify({ requestId, approvalToken });
        const baseUrl = ((api as any).defaults?.baseURL || '').replace(/\/$/, '');
        const url = `${baseUrl}/api/Auth/login-approval/cancel`;
        if (typeof fetch === 'function') {
            void fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: payload,
                keepalive: true,
            }).catch(() => {});
        }
    }, []);

    const handleCancelApproval = useCallback(async () => {
        const current = approvalState;
        setApprovalState(null);
        updateStatus('', '');
        setIsLoading(false);
        if (current) {
            try {
                await api.post('/api/Auth/login-approval/cancel', {
                    requestId: current.requestId,
                    approvalToken: current.approvalToken,
                });
            } catch {
                // Best-effort cancellation sync
            }
        }
    }, [approvalState, updateStatus]);

    useEffect(() => {
        if (!approvalState) return;
        approvalDeadlineRef.current = approvalState.deadlineMs;

        const updateCountdown = () => {
            const remaining = Math.max(
                0,
                Math.ceil((approvalDeadlineRef.current - Date.now()) / 1000)
            );
            setApprovalSecondsLeft(remaining);
            if (remaining <= 0) {
                setApprovalState(null);
                updateStatus('Login approval request expired. Please try signing in again.', 'error');
            }
        };

        updateCountdown();
        const countdownTimer = setInterval(updateCountdown, 1000);

        let cancelled = false;
        const pollStatus = async () => {
            if (cancelled) return;
            try {
                const res = await api.post<any>('/api/Auth/login-approval/status', {
                    requestId: approvalState.requestId,
                    approvalToken: approvalState.approvalToken,
                });
                if (cancelled) return;
                const outer = res.data;
                const payload = outer?.data ?? outer;
                const status = payload?.status;

                if (typeof payload?.remainingSeconds === 'number') {
                    approvalDeadlineRef.current = Date.now() + payload.remainingSeconds * 1000;
                }

                if (status === 'Approved' && payload?.auth) {
                    cancelled = true;
                    setApprovalState(null);
                    await completeLogin(payload.auth);
                    return;
                }

                if (status === 'Denied' || status === 'Expired' || status === 'Cancelled') {
                    cancelled = true;
                    setApprovalState(null);
                    updateStatus(
                        payload?.message ||
                            (status === 'Denied'
                                ? 'Login request was denied on your active device.'
                                : status === 'Cancelled'
                                    ? 'Login approval request was cancelled.'
                                    : 'Login approval request expired. Please try signing in again.'),
                        status === 'Cancelled' ? 'info' : 'error'
                    );
                }
            } catch {
                // Keep polling until expiry or user cancels
            }
        };

        const pollTimer = setInterval(() => {
            void pollStatus();
        }, APPROVAL_STATUS_POLL_MS);

        const handlePageHide = () => {
            if (!cancelled) {
                sendCancelBeacon(approvalState.requestId, approvalState.approvalToken);
            }
        };

        window.addEventListener('pagehide', handlePageHide);

        return () => {
            cancelled = true;
            clearInterval(countdownTimer);
            clearInterval(pollTimer);
            window.removeEventListener('pagehide', handlePageHide);
        };
    }, [approvalState, completeLogin, sendCancelBeacon, updateStatus]);

    const validateEmployeeId = (value: string): string => {
        if (!value.trim()) return 'Employee ID or Email is required.';
        if (value.trim().length > 254) return 'Input too long.';
        return '';
    };

    const validatePassword = (value: string): string => {
        if (!value) return 'Password is required.';
        return '';
    };

    const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();

        const idErr = validateEmployeeId(employeeId);
        const pwErr = validatePassword(password);
        setEmployeeIdError(idErr);
        setPasswordError(pwErr);
        if (idErr || pwErr) return;

        setPendingVerification(false);
        setResending(false);
        setIsLoading(true);
        updateStatus('Authenticating...', 'info');

        try {
            const response = await api.post<any>('/api/Auth/login', {
                identifier: employeeId.trim(),
                password,
            });

            const data = response.data;

            if (!data.isSuccess) {
                const msg = data.message ?? data.Message ?? 'Login failed.';
                const msgLower = msg.toLowerCase();

                if (msgLower.includes('on leave') || msgLower.includes('onleave')) {
                    navigate('/account_locked', {
                        state: {
                            employeeNumber: employeeId.trim(),
                            employeeName: data.employeeName ?? data.EmployeeName ?? `Employee #${employeeId.trim()}`,
                            reason: msg,
                            overrideToken: data.overrideToken,
                            leaveId: data.leaveId,
                        }
                    });
                    return;
                }

                if (msgLower.includes('deactivated') || msgLower.includes('locked')) {
                    navigate('/account_locked', {
                        state: {
                            employeeNumber: employeeId.trim(),
                            employeeName: data.employeeName ?? data.EmployeeName ?? `Employee #${employeeId.trim()}`,
                            reason: msg,
                        }
                    });
                    return;
                }

                if (msgLower.includes('verified') || msgLower.includes('unverified') || msgLower.includes('verification') || msgLower.includes('verify your email') || msgLower.includes('email not verified')) {
                    updateStatus('Your account is not yet verified. Please check your email for the verification link, or request a new one below.', 'error');
                    setPendingVerification(true);
                    return;
                }

                updateStatus(msg || 'Invalid Employee ID or password.', 'error');
                return;
            }

            // Unwrap ApiResponseDTO wrapper
            const d = data.data ?? data;

            if (d.requiresApproval && d.approvalRequestId && d.approvalToken) {
                updateStatus('', '');
                const deadlineMs = computeApprovalDeadlineMs(d.remainingSeconds, d.approvalExpiresAt);
                approvalDeadlineRef.current = deadlineMs;
                setApprovalState({
                    requestId: d.approvalRequestId,
                    approvalToken: d.approvalToken,
                    expiresAt: d.approvalExpiresAt || new Date(deadlineMs).toISOString(),
                    deadlineMs,
                });
                return;
            }

            await completeLogin(d);

        } catch (err: any) {
            if (err?.response?.status === 429) {
                const retryAfter = err?.response?.headers?.['retry-after'];
                const rateLimitMsg =
                    err?.response?.data?.message ||
                    err?.response?.data?.Message ||
                    (retryAfter
                        ? `Too many login attempts. Please wait ${retryAfter} seconds before trying again.`
                        : 'Too many requests. Please try again in a few moments.');
                updateStatus(rateLimitMsg, 'error');
                return;
            }
            updateStatus('System not available at the moment. Please try again later.', 'error');
        } finally {
            setIsLoading(false);
        }
    };

    const handleResendVerification = async () => {
        if (resendCooldown > 0 || resending) return;
        setResending(true);
        try {
            const trimmed = employeeId.trim();
            const cleaned = cleanEmail(trimmed);
            await api.post('/api/email-verification/resend', {
                identifier: trimmed,
                employeeID: trimmed,
                employeeNumber: trimmed,
                email: cleaned.includes('@') ? cleaned : undefined,
            });
            updateStatus('A new verification link has been sent to your email.', 'success');
            setResendCooldown(60);
        } catch (err: any) {
            const msg = err?.response?.data?.message || err.message || 'Failed to resend verification email.';
            updateStatus(msg, 'error');
            const match = msg.match(/(\d+)\s*second/i);
            if (match) {
                const sec = parseInt(match[1], 10);
                if (sec > 0) setResendCooldown(sec);
            }
        } finally {
            setResending(false);
        }
    };

    const publicWebsiteUrl = getPublicWebsiteUrl();

    return (
        <div className={`login-page-container${mounted ? ' mounted' : ''}`}>
            {/* ── SPEEDEX PUBLIC WEBSITE HEADER ── */}
            <header className="speedex-system-header">
                <div className="speedex-header-inner">
                    <a href={`${publicWebsiteUrl}/`} className="speedex-header-brand" title="Speedex Courier & Forwarder, Inc.">
                        <img src={SpeedexLogo} alt="Speedex Courier & Forwarder, Inc." className="speedex-nav-logo" />
                    </a>

                    <nav className="speedex-nav-links" aria-label="Speedex Public Website Navigation">
                        <a href={`${publicWebsiteUrl}/`} className="speedex-nav-link">Back to Home</a>
                    </nav>
                </div>
            </header>

            <div className="login-page">

                {/* ── LEFT PANEL ── */}
                <aside className="login-left">
                    <div className="login-left-content">

                        {/* Brand */}
                        <div className="login-brand">
                            <div className="brand-icon">
                                <Package size={22} />
                            </div>
                            <div>
                                <h1 className="brand-name">Speedex</h1>
                                <p className="brand-sub">COURIER & FORWARDER, INC.</p>
                            </div>
                        </div>

                        {/* Headline */}
                        <div className="login-headline">
                            <h2>
                                Fast deliveries,<br />
                                <span className="headline-accent">smarter logistics.</span>
                            </h2>
                            <p className="headline-body">
                                Manage shipments, monitor deliveries, and access your
                                operational dashboard — all in one place.
                            </p>
                        </div>

                        {/* Features */}
                        <div className="feature-list">
                            <FeatureItem
                                title="Real-Time Delivery Management System"
                                description="Live shipment visibility and updates"
                            />
                            <FeatureItem
                                title="SPEEDEX Automated Tracking System"
                                description="Personalized and organized task workflow experience"
                            />
                            <FeatureItem
                                title="Financial Management System"
                                description="Track and manage financial transactions"
                            />
                        </div>
                    </div>
                </aside>

                {/* ── RIGHT PANEL ── */}
                <main className="login-right">
                    <div className="login-card">

                        {approvalState ? (
                            <div className="approval-waiting-view" data-testid="waiting-for-approval-view">
                                <div className="card-header">
                                    <span className="header-badge">DEVICE VERIFICATION</span>
                                    <h1 className="card-title">Waiting for Confirmation</h1>
                                    <p className="card-subtitle">
                                        Check your active signed-in device and approve this login request.
                                    </p>
                                </div>

                                <div className="approval-waiting-spinner-box">
                                    <div className="approval-waiting-ring">
                                        <Loader2 size={28} className="spin" />
                                    </div>
                                    <div className="approval-waiting-status">
                                        <ShieldCheck size={16} />
                                        <span>Waiting for approval from your other session...</span>
                                    </div>
                                </div>

                                <div className="approval-waiting-timer" data-testid="waiting-for-approval-countdown">
                                    <span className="approval-waiting-timer-label">
                                        <Clock size={14} />
                                        Request expires in
                                    </span>
                                    <span className="approval-waiting-timer-seconds">{approvalSecondsLeft}s</span>
                                </div>

                                <button
                                    type="button"
                                    className="approval-cancel-btn"
                                    onClick={() => void handleCancelApproval()}
                                >
                                    <ArrowLeft size={15} />
                                    Cancel &amp; Back to Login
                                </button>
                            </div>
                        ) : (
                        <>
                        {/* Card header */}
                        <div className="card-header">
                            <span className="header-badge">LOGIN PORTAL</span>
                            <h1 className="card-title">Welcome!</h1>
                            <p className="card-subtitle">
                                Sign in to continue to your workspace.
                            </p>
                        </div>

                        {/* Status message */}
                        {statusMessage && (
                            <div className={`status-bar ${statusType}`} role="alert">
                                <StatusIcon type={statusType} />
                                {statusMessage}
                            </div>
                        )}
                        {pendingVerification && (
                            <button
                                type="button"
                                className="resend-btn"
                                onClick={handleResendVerification}
                                disabled={resending || resendCooldown > 0}
                                style={{
                                    display: 'block', margin: '8px auto 0', padding: '8px 20px',
                                    fontSize: 13, fontWeight: 600, borderRadius: 8,
                                    border: '1px solid var(--primary)', background: 'transparent',
                                    color: 'var(--primary)', cursor: (resending || resendCooldown > 0) ? 'not-allowed' : 'pointer',
                                    opacity: (resending || resendCooldown > 0) ? 0.7 : 1, fontFamily: 'inherit',
                                }}
                            >
                                {resending ? <Loader2 size={14} className="spin" style={{ marginRight: 6 }} /> : null}
                                {resending ? 'Sending...' : resendCooldown > 0 ? `Resend in ${resendCooldown}s` : 'Resend Verification Email'}
                            </button>
                        )}

                        {/* Form */}
                        <form className="login-form" onSubmit={handleSubmit} noValidate>

                            {/* Employee ID */}
                            <div className="field-group">
                                <label htmlFor="employeeId" className="field-label">
                                    Employee ID <span style={{ color: 'var(--status-failed, #E31A1A)' }}>*</span>
                                </label>
                                <div className={`field-wrapper${employeeIdError ? ' field-error' : employeeId && !employeeIdError ? ' field-success' : ''}`}>
                                    <span className="field-icon">
                                        <User size={16} />
                                    </span>
                                    <input
                                        id="employeeId"
                                        type="text"
                                        className="field-input"
                                        placeholder="e.g. 0001"
                                        value={employeeId}
                                        onChange={(e) => {
                                            setEmployeeId(e.target.value);
                                            setEmployeeIdError(validateEmployeeId(e.target.value));
                                        }}
                                        disabled={isLoading}
                                        autoComplete="username"
                                        autoFocus
                                        maxLength={254}
                                        required
                                    />
                                </div>
                                {employeeIdError && (
                                    <span className="field-err-msg">{employeeIdError}</span>
                                )}
                            </div>

                            {/* Password */}
                            <div className="field-group">
                                <label htmlFor="password" className="field-label">
                                    Password <span style={{ color: 'var(--status-failed, #E31A1A)' }}>*</span>
                                </label>
                                <div className={`field-wrapper${passwordError ? ' field-error' : password && !passwordError ? ' field-success' : ''}`}>
                                    <span className="field-icon">
                                        <Lock size={16} />
                                    </span>
                                    <input
                                        id="password"
                                        type={showPassword ? 'text' : 'password'}
                                        className="field-input"
                                        placeholder="Enter your password"
                                        value={password}
                                        onChange={(e) => {
                                            setPassword(e.target.value);
                                            setPasswordError(validatePassword(e.target.value));
                                        }}
                                        disabled={isLoading}
                                        autoComplete="current-password"
                                        maxLength={100}
                                        required
                                    />
                                    <button
                                        type="button"
                                        className="toggle-pw"
                                        onClick={() => setShowPassword((v) => !v)}
                                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                                        tabIndex={-1}
                                    >
                                        {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                                    </button>
                                </div>
                                {passwordError && (
                                    <span className="field-err-msg">{passwordError}</span>
                                )}
                            </div>

                            {/* Remember me / Forgot password */}
                            <div className="form-options">
                                <label className="remember-label">
                                    <input type="checkbox" />
                                    Remember me
                                </label>
                                <Link to="/forgotpassword_page" className="forgot-link">
                                    Forgot password?
                                </Link>
                            </div>

                            {/* Submit */}
                            <button
                                type="submit"
                                className={`submit-btn${isLoading ? ' loading' : ''}`}
                                disabled={isLoading}
                            >
                                {isLoading
                                    ? <Loader2 size={18} className="spin" />
                                    : 'LOGIN'
                                }
                            </button>

                        </form>

                        {/* ── Applicant portal divider ── */}
                        <div className="login-terms">
                            By using this service, you understand and agree to the Speedex Services{' '}
                            <a href="#" className="terms-link">Terms of Use</a> and{' '}
                            <a href="#" className="terms-link">Privacy Statement</a>.
                        </div>

                        <p className="right-footer">
                            © 2026 Speedex Courier &amp; Forwarder, Inc. All rights reserved.
                        </p>
                        </>
                        )}
                    </div>
                </main>
            </div>
        </div>
    );
}

/* ── Sub-components ── */

function FeatureItem({ title, description }: { title: string; description: string }) {
    return (
        <div className="feature-item">
            <strong>{title}</strong>
            <span>{description}</span>
        </div>
    );
}

function StatusIcon({ type }: { type: StatusType }) {
    if (type === 'error') return <AlertCircle size={16} style={{ flexShrink: 0 }} />;
    if (type === 'success') return <CheckCircle size={16} style={{ flexShrink: 0 }} />;
    return <AlertCircle size={16} style={{ flexShrink: 0 }} />;
}