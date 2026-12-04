import { useEffect, useRef, useCallback } from 'react';
import axios from 'axios';
import { clearAuthStorage, performLogout, getCentralLoginUrl, getTabAuthItem, setTabAuthItem } from './authRedirect';
import { isDeviceLoggedIn, notifySessionSuperseded } from './sessionSuperseded';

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

    const logout = useCallback(async () => {
        if (!isDeviceLoggedIn()) return;
        await performLogout({ reason: 'inactivity' });
    }, []);

    logoutRef.current = logout;

    const refreshToken = useCallback(async () => {
        if (!isDeviceLoggedIn()) return;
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
        if (!isDeviceLoggedIn()) return;
        axios.get('/api/Auth/ping', {
            headers: { 'X-Heartbeat': 'true' } as any,
        }).catch((err) => {
            handleHeartbeat401(err);
        });
    }, []);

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

        return () => {
            if (inactivityTimer.current) clearTimeout(inactivityTimer.current);
            if (heartbeatTimer.current) clearInterval(heartbeatTimer.current);
            ACTIVITY_EVENTS.forEach(event =>
                window.removeEventListener(event, handleActivity, { capture: true })
            );
        };
    }, [resetTimer, refreshToken]);
}
