import { useEffect, useRef, useCallback } from 'react';
import axios from 'axios';
import { clearAuthStorage, performLogout, getCentralLoginUrl, getTabAuthItem, setTabAuthItem } from './authRedirect';
import { isDeviceLoggedIn, isSessionSupersededActive, notifySessionSuperseded } from './sessionSuperseded';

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
    const checkSessionLiveness = useCallback(async () => {
        if (!isDeviceLoggedIn() || isSessionSupersededActive()) return;
        if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
        if (livenessInFlight.current || pingInFlight.current) return;

        livenessInFlight.current = true;
        lastLivenessAttempt.current = Date.now();
        try {
            await axios.get('/api/Auth/ping', {
                headers: { 'X-Heartbeat': 'true', 'X-Passive-Poll': 'true' } as any,
            });
            lastVerifiedAt.current = Date.now();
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
    }, [refreshToken]);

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

        return () => {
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
