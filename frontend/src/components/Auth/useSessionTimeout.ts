import { useEffect, useRef, useCallback } from 'react';
import axios from 'axios';
import { clearAuthStorage, performLogout, getCentralLoginUrl, getTabAuthItem, setTabAuthItem } from './authRedirect';
import { isDeviceLoggedIn, isSessionSupersededActive, notifySessionSuperseded } from './sessionSuperseded';
import { useToast } from '../Toast/Toast';
import { dispatchNotificationsUpdated } from '../NotificationsTab/notificationMapper';

// ---- Multi-device login alerts (piggybacked on the passive liveness poll) ----

export interface LoginAlert {
    id: string;
    title?: string;
    message?: string;
    deviceName?: string;
    location?: string;
    createdAt?: string;
}

/** Readable toast length with a manual close button (NN/g: 4-6 s for transient alerts). */
export const LOGIN_ALERT_TOAST_DURATION = 6000;
const LOGIN_ALERT_SEEN_KEY_PREFIX = 'stars_seen_login_alert_';

/**
 * Per-user localStorage key holding the last login alert this browser has shown. Shared by every tab
 * of the device, so an alert is toasted once per device rather than once per open tab.
 */
export function getLoginAlertSeenKey(): string {
    const userId = getTabAuthItem('userId') || getTabAuthItem('employeeId') || 'anonymous';
    return `${LOGIN_ALERT_SEEN_KEY_PREFIX}${userId}`;
}

/**
 * Records a login alert as already seen by this browser. The login page calls it with the alert of its
 * own sign-in, so other tabs of the same browser never toast the user's own login back at them.
 */
export function markLoginAlertSeen(alertId: string | null | undefined, userIdOverride?: string | null): void {
    if (!alertId) return;
    const key = userIdOverride ? `${LOGIN_ALERT_SEEN_KEY_PREFIX}${userIdOverride}` : getLoginAlertSeenKey();
    try {
        localStorage.setItem(key, String(alertId));
    } catch {
        // storage unavailable or full: the server still never alerts the signing-in session
    }
}

/** Login, password setup, onboarding and terms pages: a sign-in is in progress, so no login alerts. */
const AUTH_TRANSITION_ROUTES = new Set([
    '/', '/login', '/set-password', '/onboarding', '/terms-and-conditions', '/verify-email',
    '/reset-password', '/forgotpassword_page', '/account_locked', '/change-password',
]);

export function isAuthTransitionRoute(pathname: string): boolean {
    const path = (pathname || '').toLowerCase();
    return AUTH_TRANSITION_ROUTES.has(path.length > 1 ? path.replace(/\/+$/, '') : path);
}

function readLastSeenLoginAlertId(): string | null {
    try {
        return localStorage.getItem(getLoginAlertSeenKey());
    } catch {
        return null;
    }
}

function passivePollHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
        'X-Heartbeat': 'true',
        'X-Passive-Poll': 'true',
    };
    const pathname = typeof window !== 'undefined' ? window.location?.pathname ?? '' : '';
    if (isAuthTransitionRoute(pathname)) return headers;

    headers['X-Check-Login-Alert'] = 'true';
    const lastSeen = readLastSeenLoginAlertId();
    if (lastSeen) headers['X-Last-Login-Alert-Id'] = lastSeen;
    return headers;
}

function formatLoginAlertToast(alert: LoginAlert): string {
    const where = [alert.deviceName, alert.location].filter(Boolean).join(' · ');
    const title = alert.title?.trim() || 'New sign-in to your account';
    return `${title}${where ? `: ${where}` : ''}. If this wasn't you, review your active sessions.`;
}

function handleHeartbeat401(err: unknown): void {
    const status = (err as any)?.response?.status;
    if (status !== 401) return;
    if (!isDeviceLoggedIn()) return;

    const code = (err as any)?.response?.data?.code ?? '';
    const message = (err as any)?.response?.data?.message ?? '';
    if (
        code === 'SESSION_REVOKED' ||
        code === 'SESSION_SUPERSEDED' ||
        code === 'SESSION_TIMEOUT' ||
        code === 'SESSION_EXPIRED'
    ) {
        notifySessionSuperseded(message, code);
        return;
    }

    const reason =
        code === 'SESSION_TERMINATED'
            ? 'session_terminated'
            : 'session_expired';

    clearAuthStorage();
    window.location.href = `${getCentralLoginUrl()}?action=logout&reason=${reason}&system=stars`;
}

// 15-minute inactivity timeout based on real user UI interaction
const INACTIVITY_TIMEOUT = 15 * 60 * 1000;
const HEARTBEAT_INTERVAL = 5 * 60 * 1000;
const RESET_THROTTLE = 1000;
// Real user activity (scroll/click/navigate) pings the backend so its
// LastActivityAt stays fresh — throttled to avoid hammering the API.
const ACTIVITY_PING_THROTTLE = 60 * 1000;
// Passive liveness check (OIDC Session Management uses a 5s check interval).
// Only runs while the tab is visible; never extends the server inactivity timer.
const SESSION_LIVENESS_POLL_INTERVAL = 5000;
// A check this recent (minus latency slack) makes the next interval tick redundant.
const LIVENESS_RECENT_WINDOW = SESSION_LIVENESS_POLL_INTERVAL - 1000;
const FOCUS_CHECK_THROTTLE = 2000;

const ACTIVITY_EVENTS = [
    'mousedown', 'mousemove', 'click', 'keydown',
    'touchstart', 'touchmove', 'pointerdown', 'pointermove',
    'wheel', 'scroll', 'input', 'focus',
];

export function useSessionTimeout() {
    const inactivityTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const heartbeatTimer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
    const lastReset = useRef(0);
    const lastActivityPing = useRef(0);
    const lastActivityTimestamp = useRef(Date.now());
    const logoutRef = useRef<(() => void) | undefined>(undefined);
    const livenessTimer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
    const livenessInFlight = useRef(false);
    const pingInFlight = useRef(false);
    const lastVerifiedAt = useRef(0);
    const lastLivenessAttempt = useRef(0);

    const { warning } = useToast();
    const warningRef = useRef(warning);
    warningRef.current = warning;

    // 200 { loginAlert } = another session of this account just signed in (204 = nothing new).
    const handleLoginAlertResponse = useCallback((response: any) => {
        const alert: LoginAlert | undefined = response?.status === 200 ? response?.data?.loginAlert : undefined;
        if (!alert?.id) return;
        const alertId = String(alert.id);
        const key = getLoginAlertSeenKey();

        let alreadySeen = false;
        try {
            alreadySeen = localStorage.getItem(key) === alertId;
            if (!alreadySeen) localStorage.setItem(key, alertId);
        } catch {
            // storage unavailable: still show the alert
        }
        // Another tab of this device already showed it (its storage write refreshed this tab too)
        if (alreadySeen) return;

        warningRef.current(formatLoginAlertToast(alert), { duration: LOGIN_ALERT_TOAST_DURATION });
        dispatchNotificationsUpdated({ source: 'login-alert', loginAlert: alert });
    }, []);

    const logout = useCallback(async () => {
        if (!isDeviceLoggedIn()) return;
        await performLogout({ reason: 'inactivity' });
    }, []);

    logoutRef.current = logout;

    const refreshToken = useCallback(async () => {
        if (!isDeviceLoggedIn() || isSessionSupersededActive()) return;
        if (Date.now() - lastActivityTimestamp.current >= INACTIVITY_TIMEOUT) {
            return;
        }
        const token = getTabAuthItem('refreshToken');
        if (!token) return;

        try {
            const { data: raw } = await axios.post(
                '/api/Auth/refresh-token',
                { refreshToken: token },
                { headers: { 'X-Heartbeat': 'true' } as any }
            );
            const d = raw?.data ?? raw;
            if (d?.accessToken) setTabAuthItem('authToken', d.accessToken);
            if (d?.refreshToken) setTabAuthItem('refreshToken', d.refreshToken);
        } catch (err) {
            console.warn('[SessionTimeout] Heartbeat token refresh failed:', (err as any)?.message ?? err);
            handleHeartbeat401(err);
        }
    }, []);

    // Best-effort keep-alive ping: updates the backend's LastActivityAt so the
    // session timeout check is satisfied by real user activity. Uses a
    // zero-payload authenticated endpoint (no token rotation, no body).
    const pingBackend = useCallback(() => {
        if (!isDeviceLoggedIn() || isSessionSupersededActive()) return;
        pingInFlight.current = true;
        axios.get('/api/Auth/ping', {
            headers: { 'X-Heartbeat': 'true' } as any,
        }).then(() => {
            lastVerifiedAt.current = Date.now();
        }).catch((err) => {
            handleHeartbeat401(err);
        }).finally(() => {
            pingInFlight.current = false;
        });
    }, []);

    // Passive session-liveness check: detects a session revoked from another
    // device. X-Passive-Poll makes the backend validate the session from cache
    // (0 DB queries) without refreshing LastActivityAt (SEC-08 stays accurate).
    // X-Check-Login-Alert asks the same request whether another session of this
    // account has just signed in (also answered from cache); it is left off on
    // auth-transition routes such as /set-password and /onboarding.
    const checkSessionLiveness = useCallback(async () => {
        if (!isDeviceLoggedIn() || isSessionSupersededActive()) return;
        if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
        if (livenessInFlight.current || pingInFlight.current) return;

        livenessInFlight.current = true;
        lastLivenessAttempt.current = Date.now();
        try {
            const response = await axios.get('/api/Auth/ping', {
                headers: passivePollHeaders() as any,
            });
            lastVerifiedAt.current = Date.now();
            handleLoginAlertResponse(response);
        } catch (err) {
            const status = (err as any)?.response?.status;
            const code = (err as any)?.response?.data?.code;
            if (status === 401 && !code) {
                // Bare 401 = expired access token, not a revoked session: try a
                // refresh (which reports SESSION_REVOKED if the session is gone).
                await refreshToken();
            } else {
                // Typed 401s open the countdown modal; network/5xx errors are ignored.
                handleHeartbeat401(err);
            }
        } finally {
            livenessInFlight.current = false;
        }
    }, [refreshToken, handleLoginAlertResponse]);

    const resetTimer = useCallback(() => {
        if (!isDeviceLoggedIn()) {
            if (inactivityTimer.current) {
                clearTimeout(inactivityTimer.current);
                inactivityTimer.current = undefined;
            }
            return;
        }
        const now = Date.now();
        lastActivityTimestamp.current = now;
        if (now - lastReset.current < RESET_THROTTLE) return;
        lastReset.current = now;

        // Scrolling/clicking/navigating is activity: tell the backend about it
        // (throttled) so the 15-minute inactivity check never trips while the
        // user is actually using the app.
        if (now - lastActivityPing.current >= ACTIVITY_PING_THROTTLE) {
            lastActivityPing.current = now;
            pingBackend();
        }

        if (inactivityTimer.current) clearTimeout(inactivityTimer.current);
        inactivityTimer.current = setTimeout(() => {
            logoutRef.current?.();
        }, INACTIVITY_TIMEOUT);
    }, [pingBackend]);

    useEffect(() => {
        const handleActivity = () => resetTimer();

        ACTIVITY_EVENTS.forEach(event =>
            window.addEventListener(event, handleActivity, { capture: true })
        );

        resetTimer();

        heartbeatTimer.current = setInterval(refreshToken, HEARTBEAT_INTERVAL);

        livenessTimer.current = setInterval(() => {
            if (Date.now() - lastVerifiedAt.current < LIVENESS_RECENT_WINDOW) return;
            void checkSessionLiveness();
        }, SESSION_LIVENESS_POLL_INTERVAL);

        // Immediate (throttled) check when the user returns to the tab or the
        // network comes back, instead of waiting for the next interval tick.
        const handleReturn = () => {
            if (Date.now() - lastLivenessAttempt.current < FOCUS_CHECK_THROTTLE) return;
            void checkSessionLiveness();
        };
        const handleVisibility = () => {
            if (document.visibilityState === 'visible') handleReturn();
        };
        document.addEventListener('visibilitychange', handleVisibility);
        window.addEventListener('focus', handleReturn);
        window.addEventListener('online', handleReturn);

        // Another tab of this device showed a login alert: refresh this tab's
        // notifications too, without a second toast.
        const handleStorage = (e: StorageEvent) => {
            if (!e.newValue || e.newValue === e.oldValue) return;
            if (e.key !== getLoginAlertSeenKey()) return;
            dispatchNotificationsUpdated({ source: 'login-alert', loginAlertId: e.newValue });
        };
        window.addEventListener('storage', handleStorage);

        return () => {
            window.removeEventListener('storage', handleStorage);
            if (inactivityTimer.current) clearTimeout(inactivityTimer.current);
            if (heartbeatTimer.current) clearInterval(heartbeatTimer.current);
            if (livenessTimer.current) clearInterval(livenessTimer.current);
            document.removeEventListener('visibilitychange', handleVisibility);
            window.removeEventListener('focus', handleReturn);
            window.removeEventListener('online', handleReturn);
            ACTIVITY_EVENTS.forEach(event =>
                window.removeEventListener(event, handleActivity, { capture: true })
            );
        };
    }, [resetTimer, refreshToken, checkSessionLiveness]);
}
