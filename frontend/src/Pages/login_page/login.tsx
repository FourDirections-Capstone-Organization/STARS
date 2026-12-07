import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Package, User, Lock, Eye, EyeOff, AlertCircle, CheckCircle, Loader2, Mail, Clock, ArrowLeft, RefreshCw, Smartphone, ShieldCheck, ChevronRight } from 'lucide-react';
import { useToast } from '../../components/Toast/Toast';
import api from '../../api';
import SpeedexLogo from '../../assets/SpeedexLogo.jpg';
import { captureRedirectUriFromQuery, getStoredRedirectUri, redirectToExternalPortal, bootstrapIncomingAuth, normalizeRole, dashboardRoutes, getDashboardRoute, getPublicWebsiteUrl, getTabAuthItem, setTabAuthItem, removeTabAuthItem } from '../../components/Auth/authRedirect';
import { clearVoluntaryLogout } from '../../components/Auth/sessionSuperseded';
import { cleanEmail } from '../../utils/emailHelper';
import { authCookieConfig } from '../../utils/authCookieConfig';
import {
    LoginLockout,
    clearLoginLockout,
    formatCountdown,
    parseLoginLockout,
    readLoginLockout,
    saveLoginLockout,
    useLockoutCountdown,
} from '../../utils/loginLockout';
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

type MfaMethod = 'totp' | 'email';
type MfaSelectedMethod = 'choose' | MfaMethod;

/** Temporary login lockout for one identifier (normalized). */
type ActiveLoginLockout = LoginLockout & { identifier: string };

interface MfaChallengeState {
    challengeId: string;
    challengeToken: string;
    maskedEmail: string;
    availableMethods: MfaMethod[];
    selectedMethod: MfaSelectedMethod;
    emailCodeSent: boolean;
    deadlineMs: number;
    resendAvailableMs: number;
    resendsRemaining: number | null;
}

const OTP_LENGTH = 6;
const DEFAULT_OTP_LIFETIME_SECONDS = 300;
const DEFAULT_RESEND_COOLDOWN_SECONDS = 60;

/** MFA error codes that end the challenge: the user must sign in again. */
const MFA_TERMINAL_CODES = new Set([
    'MFA_LOCKED',
    'MFA_CHALLENGE_INVALID',
    'MFA_CODE_ALREADY_USED',
    'MFA_CHALLENGE_CANCELLED',
]);

function parseAvailableMethods(raw: unknown): MfaMethod[] {
    const list = Array.isArray(raw)
        ? raw.filter((m): m is MfaMethod => m === 'totp' || m === 'email')
        : [];
    // Email is always a valid fallback (lost-phone recovery); older servers omit the list entirely.
    return list.length > 0 ? Array.from(new Set(list)) : ['email'];
}

function computeDeadlineMs(remainingSeconds?: number | null, expiresAt?: string | null, fallbackSeconds = DEFAULT_OTP_LIFETIME_SECONDS): number {
    if (typeof remainingSeconds === 'number' && Number.isFinite(remainingSeconds) && remainingSeconds >= 0) {
        return Date.now() + remainingSeconds * 1000;
    }
    if (expiresAt) {
        const parsed = new Date(expiresAt).getTime();
        if (Number.isFinite(parsed)) return parsed;
    }
    return Date.now() + fallbackSeconds * 1000;
}

function readMfaError(err: any): { code: string; message: string; remainingAttempts?: number; retryAfterSeconds?: number; status?: number } {
    const body = err?.response?.data ?? {};
    const retryHeader = Number(err?.response?.headers?.['retry-after']);
    return {
        code: body.code ?? body.Code ?? '',
        message: body.message ?? body.Message ?? '',
        remainingAttempts: body.remainingAttempts ?? body.RemainingAttempts,
        retryAfterSeconds: body.retryAfterSeconds ?? body.RetryAfterSeconds ?? (Number.isFinite(retryHeader) ? retryHeader : undefined),
        status: err?.response?.status,
    };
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
    const [mfaState, setMfaState] = useState<MfaChallengeState | null>(null);
    const [otpCode, setOtpCode] = useState('');
    const [mfaSecondsLeft, setMfaSecondsLeft] = useState(0);
    const [mfaResendSecondsLeft, setMfaResendSecondsLeft] = useState(0);
    const [mfaVerifying, setMfaVerifying] = useState(false);
    const [mfaResending, setMfaResending] = useState(false);
    const [mfaSendingEmail, setMfaSendingEmail] = useState(false);
    const [rememberDevice, setRememberDevice] = useState(false);
    const otpInputRef = useRef<HTMLInputElement | null>(null);
    const [lockout, setLockout] = useState<ActiveLoginLockout | null>(null);
    const lockoutSecondsLeft = useLockoutCountdown(lockout?.deadlineMs ?? null);
    const isLockedOut = lockout !== null && lockoutSecondsLeft > 0;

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
        if (params.get('reason') === 'inactivity') {
            updateStatus('You were logged out due to 15 minutes of inactivity.', 'info');
        }

        // If redirect_uri is specified, stay on login page to authenticate
        if (redirectParam) {
            return;
        }

        // 3. Fallback & Protected Routes:
        // If no redirect_uri and valid token already exists in localStorage, automatically direct to dashboard
        const storedToken = getTabAuthItem('authToken');
        const storedRole = getTabAuthItem('userRole') || getTabAuthItem('role');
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

    // A lockout belongs to one account: restore it (sessionStorage survives a refresh) when the
    // typed identifier has an active one, and drop it when the user switches to another identifier.
    useEffect(() => {
        const identifier = employeeId.trim().toLowerCase();
        const stored = readLoginLockout(identifier);
        setLockout(stored ? { ...stored, identifier } : null);
    }, [employeeId]);

    // Countdown reached 00:00: re-enable the form. The server lockout has expired by then too.
    useEffect(() => {
        if (lockout && lockoutSecondsLeft === 0) {
            clearLoginLockout(lockout.identifier);
            setLockout(null);
            updateStatus('Your temporary lockout has ended. You can sign in again.', 'info');
        }
    }, [lockout, lockoutSecondsLeft, updateStatus]);

    const startLockout = useCallback((next: LoginLockout) => {
        const identifier = employeeId.trim().toLowerCase();
        saveLoginLockout(identifier, next);
        setLockout({ ...next, identifier });
        setPassword('');
        setShowPassword(false);
        updateStatus('', '');
    }, [employeeId, updateStatus]);

    /** Unlocked early (password reset / Manager unlock): let the user try again; the server still enforces. */
    const dismissLockout = useCallback(() => {
        if (lockout) clearLoginLockout(lockout.identifier);
        setLockout(null);
        updateStatus('', '');
    }, [lockout, updateStatus]);

    const completeLogin = useCallback(async (d: any) => {
        const roleMap: Record<number, string> = { 0: 'Manager', 1: 'Coordinator', 2: 'Dispatcher', 3: 'Encoder', 4: 'Courier', 5: 'Accountant' };
        const roleStr = roleMap[d.role] ?? d.role?.toString?.() ?? '';
        const normalizedRole = normalizeRole(roleStr);

        if (!normalizedRole) {
            updateStatus(`Unknown role: "${roleStr}". Contact your administrator.`, 'error');
            return;
        }

        clearVoluntaryLogout();
        removeTabAuthItem('allowedSystems'); // no stale per-tab systems from a previous account
        setTabAuthItem('authToken', d.accessToken);
        if (d.refreshToken) {
            setTabAuthItem('refreshToken', d.refreshToken);
        }
        setTabAuthItem('userRole', normalizedRole);
        setTabAuthItem('role', normalizedRole);
        setTabAuthItem('employeeId', d.employeeNumber ?? employeeId.trim());
        setTabAuthItem('isPasswordChanged', (d.isPasswordChanged ?? false).toString());
        setTabAuthItem('hasAcceptedTerms', (d.hasAcceptedTerms ?? false).toString());
        setTabAuthItem('termsVersionAccepted', d.termsVersionAccepted ?? '');
        setTabAuthItem('email', d.email ?? '');
        if (d.allowedSystems) {
            setTabAuthItem('allowedSystems', d.allowedSystems);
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
                    setTabAuthItem('userId', String(uId));
                    setTabAuthItem('accountId', String(uId));
                }
                const contact = me.contactNumber ?? me.ContactNumber ?? me.phoneNumber ?? me.PhoneNumber ?? me.phone ?? '';
                if (contact) {
                    setTabAuthItem('contactNumber', contact);
                }
                const fn = me.firstName ?? me.FirstName ?? '';
                const mn = me.middleName ?? me.MiddleName ?? '';
                const ln = me.lastName ?? me.LastName ?? '';
                const sx = me.suffix ?? me.Suffix ?? '';
                if (fn) setTabAuthItem('firstName', fn);
                if (mn) setTabAuthItem('middleName', mn);
                if (ln) setTabAuthItem('lastName', ln);
                if (sx) setTabAuthItem('suffix', sx);
                const fullName = [fn, mn, ln, sx]
                    .filter(Boolean).join(' ');
                setTabAuthItem('employeeName', fullName || d.fullName || me.fullName || d.employeeName || '');
            }
        } catch {
            const fallbackId = d.id ?? d.userId;
            if (fallbackId) {
                setTabAuthItem('userId', String(fallbackId));
                setTabAuthItem('accountId', String(fallbackId));
            }
            setTabAuthItem('employeeName', d.fullName || d.employeeName || '');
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
            const fullName = getTabAuthItem('employeeName') || d.fullName || d.employeeName || '';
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

    // Live MFA countdown (code expiry + resend cooldown), synced from server-provided remaining seconds.
    useEffect(() => {
        if (!mfaState) return;
        const tick = () => {
            const now = Date.now();
            setMfaSecondsLeft(Math.max(0, Math.ceil((mfaState.deadlineMs - now) / 1000)));
            setMfaResendSecondsLeft(Math.max(0, Math.ceil((mfaState.resendAvailableMs - now) / 1000)));
        };
        tick();
        const timer = setInterval(tick, 1000);
        return () => clearInterval(timer);
    }, [mfaState]);

    useEffect(() => {
        if (mfaState) otpInputRef.current?.focus();
    }, [mfaState?.challengeId, mfaState?.selectedMethod]); // eslint-disable-line react-hooks/exhaustive-deps

    const exitMfa = useCallback((message = '', type: StatusType = '') => {
        setMfaState(null);
        setOtpCode('');
        setMfaVerifying(false);
        setMfaResending(false);
        setMfaSendingEmail(false);
        setRememberDevice(false);
        updateStatus(message, type);
    }, [updateStatus]);

    const selectMfaMethod = useCallback((method: MfaSelectedMethod) => {
        setMfaState((prev) => prev && { ...prev, selectedMethod: method });
        setOtpCode('');
        updateStatus('', '');
    }, [updateStatus]);

    /** Chooses Email OTP: dispatches the first code on demand (deferred dispatch) or just switches if already sent. */
    const handleChooseEmail = async () => {
        if (!mfaState || mfaSendingEmail) return;
        if (mfaState.emailCodeSent) {
            selectMfaMethod('email');
            return;
        }
        setMfaSendingEmail(true);
        try {
            const res = await api.post<any>('/api/Auth/mfa/send-email', {
                challengeId: mfaState.challengeId,
                challengeToken: mfaState.challengeToken,
            });
            const d = res.data?.data ?? res.data;
            setMfaState((prev) => prev && {
                ...prev,
                emailCodeSent: true,
                selectedMethod: 'email',
                deadlineMs: computeDeadlineMs(d?.remainingSeconds, d?.expiresAt),
                resendAvailableMs: Date.now() + (d?.resendCooldownSeconds ?? DEFAULT_RESEND_COOLDOWN_SECONDS) * 1000,
                resendsRemaining: typeof d?.resendsRemaining === 'number' ? d.resendsRemaining : prev.resendsRemaining,
            });
            setOtpCode('');
            updateStatus(`A verification code was sent to ${mfaState.maskedEmail}.`, 'success');
        } catch (err: any) {
            const { code, message, retryAfterSeconds, status } = readMfaError(err);
            if (MFA_TERMINAL_CODES.has(code)) {
                exitMfa(message || 'Verification failed. Please sign in again.', 'error');
                return;
            }
            if (code === 'MFA_RESEND_COOLDOWN' && retryAfterSeconds) {
                setMfaState((prev) => prev && { ...prev, resendAvailableMs: Date.now() + retryAfterSeconds * 1000 });
            }
            updateStatus(
                message || (status === 429
                    ? 'Too many requests. Please wait a moment and try again.'
                    : 'Unable to send the verification code. Please try again.'),
                'error'
            );
        } finally {
            setMfaSendingEmail(false);
        }
    };

    const handleVerifyOtp = async (e?: React.FormEvent<HTMLFormElement>) => {
        e?.preventDefault();
        if (!mfaState || mfaVerifying) return;
        if (otpCode.length !== OTP_LENGTH) {
            updateStatus(`Enter the ${OTP_LENGTH}-digit verification code.`, 'error');
            return;
        }

        setMfaVerifying(true);
        updateStatus('Verifying code...', 'info');
        try {
            const res = await api.post<any>('/api/Auth/mfa/verify', {
                challengeId: mfaState.challengeId,
                challengeToken: mfaState.challengeToken,
                code: otpCode,
                method: mfaState.selectedMethod === 'totp' ? 'totp' : 'email',
                rememberDevice,
            }, authCookieConfig);
            const d = res.data?.data ?? res.data;
            setMfaState(null);
            setOtpCode('');
            setRememberDevice(false);
            await completeLogin(d);
        } catch (err: any) {
            const { code, message, remainingAttempts, status } = readMfaError(err);
            if (MFA_TERMINAL_CODES.has(code)) {
                exitMfa(message || 'Verification failed. Please sign in again.', 'error');
                return;
            }
            setOtpCode('');
            otpInputRef.current?.focus();
            if (code === 'MFA_EMAIL_NOT_SENT' || code === 'MFA_TOTP_NOT_ENABLED') {
                setMfaState((prev) => prev && { ...prev, selectedMethod: 'choose' });
                updateStatus(message || 'Please choose a verification method.', 'error');
            } else if (code === 'MFA_INVALID_CODE') {
                const attemptsText = typeof remainingAttempts === 'number'
                    ? ` ${remainingAttempts} attempt${remainingAttempts === 1 ? '' : 's'} remaining.`
                    : '';
                updateStatus(`Invalid verification code.${attemptsText}`, 'error');
            } else if (code) {
                updateStatus(message || 'Verification failed. Please try again.', 'error');
            } else if (status === 429) {
                updateStatus('Too many verification attempts. Please wait a moment and try again.', 'error');
            } else {
                updateStatus('System not available at the moment. Please try again later.', 'error');
            }
        } finally {
            setMfaVerifying(false);
        }
    };

    const handleResendOtp = async () => {
        if (!mfaState || mfaResending || mfaResendSecondsLeft > 0 || mfaState.resendsRemaining === 0) return;
        setMfaResending(true);
        try {
            const res = await api.post<any>('/api/Auth/mfa/resend', {
                challengeId: mfaState.challengeId,
                challengeToken: mfaState.challengeToken,
            });
            const d = res.data?.data ?? res.data;
            setMfaState((prev) => prev && {
                ...prev,
                deadlineMs: computeDeadlineMs(d?.remainingSeconds, d?.expiresAt),
                resendAvailableMs: Date.now() + (d?.resendCooldownSeconds ?? DEFAULT_RESEND_COOLDOWN_SECONDS) * 1000,
                resendsRemaining: typeof d?.resendsRemaining === 'number' ? d.resendsRemaining : prev.resendsRemaining,
            });
            setOtpCode('');
            otpInputRef.current?.focus();
            updateStatus(`A new verification code was sent to ${mfaState.maskedEmail}.`, 'success');
        } catch (err: any) {
            const { code, message, retryAfterSeconds } = readMfaError(err);
            if (MFA_TERMINAL_CODES.has(code)) {
                exitMfa(message || 'Verification failed. Please sign in again.', 'error');
                return;
            }
            if (code === 'MFA_RESEND_COOLDOWN' && retryAfterSeconds) {
                setMfaState((prev) => prev && { ...prev, resendAvailableMs: Date.now() + retryAfterSeconds * 1000 });
            } else if (code === 'MFA_MAX_RESENDS_REACHED') {
                setMfaState((prev) => prev && { ...prev, resendsRemaining: 0 });
            }
            updateStatus(message || 'Unable to resend the verification code. Please try again.', 'error');
        } finally {
            setMfaResending(false);
        }
    };

    const handleCancelMfa = async () => {
        const current = mfaState;
        exitMfa();
        if (!current) return;
        try {
            await api.post('/api/Auth/mfa/cancel', {
                challengeId: current.challengeId,
                challengeToken: current.challengeToken,
            });
        } catch {
            // Best-effort: an abandoned challenge also expires server-side.
        }
    };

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
        if (isLockedOut) return;

        setPendingVerification(false);
        setResending(false);
        setIsLoading(true);
        updateStatus('Authenticating...', 'info');

        try {
            const response = await api.post<any>('/api/Auth/login', {
                identifier: employeeId.trim(),
                password,
            }, authCookieConfig);

            const data = response.data;

            if (!data.isSuccess) {
                const temporaryLockout = parseLoginLockout(data);
                if (temporaryLockout) {
                    startLockout(temporaryLockout);
                    return;
                }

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

                // Permanent restrictions only (deactivated / legacy permanent lockout); temporary lockouts stay inline.
                if (msgLower.includes('deactivated') || (msgLower.includes('locked') && !msgLower.includes('temporarily'))) {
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

            if (d.requiresMfa && d.mfaChallengeId && d.mfaChallengeToken) {
                // Password step passed; the password is no longer needed client-side.
                setPassword('');
                setShowPassword(false);
                setOtpCode('');
                const emailCodeSent = d.emailCodeSent === true;
                setMfaState({
                    challengeId: d.mfaChallengeId,
                    challengeToken: d.mfaChallengeToken,
                    maskedEmail: d.maskedEmail || 'your registered email',
                    availableMethods: parseAvailableMethods(d.availableMfaMethods),
                    // No email is sent at login: the user picks a method first (unless a legacy server already sent one).
                    emailCodeSent,
                    selectedMethod: emailCodeSent ? 'email' : 'choose',
                    deadlineMs: computeDeadlineMs(d.remainingSeconds, d.mfaExpiresAt),
                    resendAvailableMs: Date.now() + (d.resendCooldownSeconds ?? DEFAULT_RESEND_COOLDOWN_SECONDS) * 1000,
                    resendsRemaining: null,
                });
                updateStatus('', '');
                return;
            }

            // A pending-MFA response has no tokens and default profile flags; never treat it as a session.
            if (d.requiresMfa) {
                updateStatus('Unable to start verification. Please try signing in again.', 'error');
                return;
            }

            await completeLogin(d);

        } catch (err: any) {
            if (err?.response?.status === 429) {
                const retryAfter = err?.response?.headers?.['retry-after'];
                const temporaryLockout = parseLoginLockout(err?.response?.data, retryAfter);
                if (temporaryLockout) {
                    startLockout(temporaryLockout);
                    return;
                }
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

                        {mfaState && mfaState.selectedMethod === 'choose' ? (
                            <div className="mfa-otp-view" data-testid="mfa-method-chooser">
                                <div className="card-header">
                                    <span className="header-badge">TWO-FACTOR VERIFICATION</span>
                                    <h1 className="card-title">Choose Verification Method</h1>
                                    <p className="card-subtitle">
                                        Select how you want to verify it&apos;s you.
                                    </p>
                                </div>

                                {statusMessage && (
                                    <div className={`status-bar ${statusType}`} role="alert">
                                        <StatusIcon type={statusType} />
                                        {statusMessage}
                                    </div>
                                )}

                                <div className="mfa-method-list">
                                    {mfaState.availableMethods.includes('totp') ? (
                                        <button
                                            type="button"
                                            className="mfa-method-card"
                                            data-testid="mfa-method-totp"
                                            onClick={() => selectMfaMethod('totp')}
                                            disabled={mfaSendingEmail}
                                        >
                                            <span className="mfa-method-icon"><Smartphone size={20} /></span>
                                            <span className="mfa-method-text">
                                                <strong>Authenticator App <em className="mfa-method-pill">Instant</em></strong>
                                                <span>Enter the {OTP_LENGTH}-digit code from your authenticator app.</span>
                                            </span>
                                            <ChevronRight size={18} className="mfa-method-chevron" />
                                        </button>
                                    ) : (
                                        <div className="mfa-method-card is-disabled" data-testid="mfa-method-totp-disabled" aria-disabled="true">
                                            <span className="mfa-method-icon"><Smartphone size={20} /></span>
                                            <span className="mfa-method-text">
                                                <strong>Authenticator App</strong>
                                                <span>Not set up &mdash; enable in Profile &rarr; Security after signing in.</span>
                                            </span>
                                        </div>
                                    )}

                                    <button
                                        type="button"
                                        className="mfa-method-card"
                                        data-testid="mfa-method-email"
                                        onClick={() => void handleChooseEmail()}
                                        disabled={mfaSendingEmail}
                                    >
                                        <span className="mfa-method-icon"><Mail size={20} /></span>
                                        <span className="mfa-method-text">
                                            <strong>Email Verification Code</strong>
                                            <span>Send a {OTP_LENGTH}-digit code to <b data-testid="mfa-masked-email">{mfaState.maskedEmail}</b>.</span>
                                        </span>
                                        {mfaSendingEmail
                                            ? <Loader2 size={18} className="spin mfa-method-chevron" />
                                            : <ChevronRight size={18} className="mfa-method-chevron" />}
                                    </button>
                                </div>

                                <div className="mfa-otp-secondary">
                                    <button
                                        type="button"
                                        className="mfa-otp-secondary-btn"
                                        onClick={() => void handleCancelMfa()}
                                        disabled={mfaSendingEmail}
                                    >
                                        <ArrowLeft size={15} />
                                        Cancel &amp; Back to Login
                                    </button>
                                </div>
                            </div>
                        ) : mfaState ? (
                            <form className="mfa-otp-view" data-testid="mfa-otp-view" onSubmit={handleVerifyOtp} noValidate>
                                <div className="card-header">
                                    <span className="header-badge">TWO-FACTOR VERIFICATION</span>
                                    <h1 className="card-title">
                                        {mfaState.selectedMethod === 'totp' ? 'Authenticator App' : 'Check Your Email'}
                                    </h1>
                                    <p className="card-subtitle">
                                        Enter the {OTP_LENGTH}-digit code to finish signing in.
                                    </p>
                                </div>

                                {statusMessage && (
                                    <div className={`status-bar ${statusType}`} role="alert">
                                        <StatusIcon type={statusType} />
                                        {statusMessage}
                                    </div>
                                )}

                                <div className="mfa-otp-notice">
                                    {mfaState.selectedMethod === 'totp' ? <ShieldCheck size={16} /> : <Mail size={16} />}
                                    {mfaState.selectedMethod === 'totp' ? (
                                        <span data-testid="mfa-totp-notice">
                                            Open your authenticator app (e.g. Google Authenticator) and enter the current code.
                                        </span>
                                    ) : (
                                        <span>
                                            We sent a verification code to <strong data-testid="mfa-masked-email">{mfaState.maskedEmail}</strong>.
                                        </span>
                                    )}
                                </div>

                                <div className="field-group">
                                    <label htmlFor="mfaOtpCode" className="field-label">
                                        Verification Code <span style={{ color: 'var(--status-failed, #E31A1A)' }}>*</span>
                                    </label>
                                    <input
                                        id="mfaOtpCode"
                                        ref={otpInputRef}
                                        type="text"
                                        className="mfa-otp-input"
                                        inputMode="numeric"
                                        autoComplete="one-time-code"
                                        pattern="[0-9]*"
                                        maxLength={OTP_LENGTH}
                                        placeholder={'0'.repeat(OTP_LENGTH)}
                                        value={otpCode}
                                        onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, OTP_LENGTH))}
                                        disabled={mfaVerifying}
                                        aria-describedby="mfa-otp-countdown"
                                    />
                                </div>

                                <div
                                    id="mfa-otp-countdown"
                                    className={`mfa-otp-timer${mfaSecondsLeft <= 0 ? ' is-expired' : ''}`}
                                    data-testid="mfa-otp-countdown"
                                >
                                    <span className="mfa-otp-timer-label">
                                        <Clock size={14} />
                                        {mfaSecondsLeft > 0
                                            ? (mfaState.selectedMethod === 'totp' ? 'Sign-in session expires in' : 'Code expires in')
                                            : (mfaState.selectedMethod === 'totp' ? 'Session expired. Please sign in again.' : 'Code expired. Request a new code.')}
                                    </span>
                                    {mfaSecondsLeft > 0 && (
                                        <span className="mfa-otp-timer-value">{formatCountdown(mfaSecondsLeft)}</span>
                                    )}
                                </div>

                                <div className="mfa-trust-device">
                                    <input
                                        id="mfaRememberDevice"
                                        type="checkbox"
                                        data-testid="mfa-remember-device"
                                        checked={rememberDevice}
                                        onChange={(e) => setRememberDevice(e.target.checked)}
                                        disabled={mfaVerifying}
                                        aria-describedby="mfaRememberDeviceHelp"
                                    />
                                    <div className="mfa-trust-device-text">
                                        <label htmlFor="mfaRememberDevice">Trust this device for 30 days</label>
                                        <span id="mfaRememberDeviceHelp">Skip verification codes on this browser for 30 days. Don't check on shared computers.</span>
                                    </div>
                                </div>

                                <button
                                    type="submit"
                                    className={`submit-btn${mfaVerifying ? ' loading' : ''}`}
                                    disabled={mfaVerifying || otpCode.length !== OTP_LENGTH || mfaSecondsLeft <= 0}
                                >
                                    {mfaVerifying ? <Loader2 size={18} className="spin" /> : 'Verify & Sign In'}
                                </button>

                                <div className="mfa-otp-secondary">
                                    {mfaState.selectedMethod === 'email' && (
                                        <button
                                            type="button"
                                            className="mfa-otp-secondary-btn"
                                            onClick={() => void handleResendOtp()}
                                            disabled={mfaResending || mfaVerifying || mfaResendSecondsLeft > 0 || mfaState.resendsRemaining === 0}
                                        >
                                            {mfaResending ? <Loader2 size={15} className="spin" /> : <RefreshCw size={15} />}
                                            {mfaResending
                                                ? 'Sending...'
                                                : mfaState.resendsRemaining === 0
                                                    ? 'No Resends Left'
                                                    : mfaResendSecondsLeft > 0
                                                        ? `Resend in ${mfaResendSecondsLeft}s`
                                                        : 'Resend Code'}
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        className="mfa-otp-secondary-btn"
                                        data-testid="mfa-switch-method"
                                        onClick={() => selectMfaMethod('choose')}
                                        disabled={mfaVerifying || mfaSendingEmail}
                                    >
                                        <RefreshCw size={15} />
                                        Use another verification method
                                    </button>
                                    <button
                                        type="button"
                                        className="mfa-otp-secondary-btn"
                                        onClick={() => void handleCancelMfa()}
                                        disabled={mfaVerifying}
                                    >
                                        <ArrowLeft size={15} />
                                        Cancel &amp; Back to Login
                                    </button>
                                </div>
                            </form>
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
                        {isLockedOut && lockout && (
                            <div className="login-lockout-banner" role="alert" data-testid="login-lockout-banner">
                                <div className="login-lockout-title">
                                    <Clock size={16} />
                                    <strong>Account temporarily locked</strong>
                                    {lockout.durationMinutes !== null && (
                                        <span className="login-lockout-duration" data-testid="login-lockout-duration">
                                            {lockout.durationMinutes} min cooldown
                                        </span>
                                    )}
                                </div>
                                <p className="login-lockout-text">
                                    Too many failed sign-in attempts. You can try again in{' '}
                                    <span className="login-lockout-timer" data-testid="login-lockout-countdown">
                                        {formatCountdown(lockoutSecondsLeft)}
                                    </span>
                                    .
                                </p>
                                <div className="login-lockout-actions">
                                    <Link to="/forgotpassword_page" className="login-lockout-reset" data-testid="login-lockout-forgot">
                                        Forgot password? Reset it to unlock now
                                    </Link>
                                    <button type="button" className="login-lockout-dismiss" onClick={dismissLockout}>
                                        Already unlocked? Try again
                                    </button>
                                </div>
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
                                disabled={isLoading || isLockedOut}
                                data-testid="login-submit"
                            >
                                {isLoading
                                    ? <Loader2 size={18} className="spin" />
                                    : isLockedOut
                                        ? `LOCKED · ${formatCountdown(lockoutSecondsLeft)}`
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