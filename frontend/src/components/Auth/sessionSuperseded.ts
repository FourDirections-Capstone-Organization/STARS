import { clearAuthStorage, getCentralLoginUrl, getTabAuthItem } from './authRedirect';

export const SESSION_SUPERSEDED_COUNTDOWN_SECONDS = 10;

const PUBLIC_AUTH_ROUTES = new Set([
    '/',
    '/login',
    '/account_locked',
    '/reset-password',
    '/forgotpassword_page',
    '/verify-email',
]);

type SupersededHandler = (message?: string, code?: string) => void;

let activeHandler: SupersededHandler | null = null;
let isHandlingSuperseded = false;
let isVoluntaryLogout = false;
let lastSessionEndedCode: string | undefined;

export function markVoluntaryLogout(): void {
    isVoluntaryLogout = true;
}

export function clearVoluntaryLogout(): void {
    isVoluntaryLogout = false;
}

export function isDeviceLoggedIn(): boolean {
    if (isVoluntaryLogout) return false;
    if (typeof window === 'undefined') return false;
    if (!getTabAuthItem('authToken')) return false;

    const pathname = (window.location?.pathname || '').toLowerCase();
    if (pathname && PUBLIC_AUTH_ROUTES.has(pathname)) {
        return false;
    }

    return true;
}

/** True while the forced-logout countdown modal is active; pollers must stop. */
export function isSessionSupersededActive(): boolean {
    return isHandlingSuperseded;
}

export function registerSessionSupersededHandler(handler: SupersededHandler | null): void {
    activeHandler = handler;
    if (!handler) {
        isHandlingSuperseded = false;
        lastSessionEndedCode = undefined;
    }
}

function resolveLogoutReason(code?: string): string {
    if (code === 'SESSION_REVOKED') return 'session_revoked';
    if (code === 'SESSION_TIMEOUT' || code === 'SESSION_EXPIRED') return 'inactivity';
    return 'session_superseded';
}

export function redirectForSessionSuperseded(code?: string): void {
    const reason = resolveLogoutReason(code ?? lastSessionEndedCode);
    isHandlingSuperseded = false;
    lastSessionEndedCode = undefined;
    clearAuthStorage();
    window.location.href = `${getCentralLoginUrl()}?action=logout&reason=${reason}&system=stars`;
}

export function notifySessionSuperseded(message?: string, code?: string): void {
    if (!isDeviceLoggedIn()) {
        return;
    }

    lastSessionEndedCode = code;

    if (activeHandler) {
        if (isHandlingSuperseded) return;
        isHandlingSuperseded = true;
        activeHandler(message, code);
        return;
    }
    redirectForSessionSuperseded(code);
}
