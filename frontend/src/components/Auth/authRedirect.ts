import api from '../../api';
import { markVoluntaryLogout } from './sessionSuperseded';

/**
 * Utility to manage redirection and token handoff between STARS and external portals (e.g. speedex-system.vercel.app / Speedex Central Portal).
 */


/**
 * Per-tab auth storage. `sessionStorage` is the per-tab owner so two accounts
 * (e.g. Manager in Tab 1, Encoder in Tab 2) never overwrite each other's
 * credentials. `localStorage` is a cross-tab fallback: when the tab has no
 * session of its own yet (fresh tab / SSO duplicate) the value is read from
 * `localStorage` and snapshotted into `sessionStorage`.
 */
export function getTabAuthItem(key: string): string | null {
    if (typeof window === 'undefined') return null;
    try {
        const own = sessionStorage.getItem(key);
        if (own !== null) return own;
        // An isolated tab never adopts another tab's session (see isolateTabFromSharedSession)
        if (sessionStorage.getItem(TAB_ISOLATED_KEY) === '1') return null;
    } catch {
        // sessionStorage unavailable – fall through to localStorage
    }
    const shared = localStorage.getItem(key);
    if (shared !== null) {
        try {
            sessionStorage.setItem(key, shared);
        } catch {
            // ignore quota / access errors
        }
    }
    return shared;
}

/** Writes to this tab's sessionStorage and mirrors to localStorage (fallback for new tabs). */
export function setTabAuthItem(key: string, value: string): void {
    if (typeof window === 'undefined') return;
    try {
        sessionStorage.setItem(key, value);
        // Signing in gives the tab its own session, so it no longer needs isolating
        if (key === 'authToken') sessionStorage.removeItem(TAB_ISOLATED_KEY);
    } catch {
        // ignore
    }
    localStorage.setItem(key, value);
}

const TAB_ISOLATED_KEY = 'stars_tab_isolated';

/**
 * Detaches this tab from the session shared through `localStorage`. Used by public pages that act for
 * someone other than the signed-in user: an email verification link opened in a new tab must lead to the
 * login form for the verified employee, not into the account signed in on another tab (e.g. the Manager
 * who created the account). Only this tab's `sessionStorage` is touched, so other tabs stay signed in.
 * The isolation ends when this tab signs in.
 */
export function isolateTabFromSharedSession(): void {
    if (typeof window === 'undefined') return;
    try {
        AUTH_STORAGE_KEYS.forEach(k => sessionStorage.removeItem(k));
        sessionStorage.setItem(TAB_ISOLATED_KEY, '1');
    } catch {
        // sessionStorage unavailable: nothing to isolate
    }
}

/** Removes a key from this tab's sessionStorage only. */
export function removeTabAuthItem(key: string): void {
    if (typeof window === 'undefined') return;
    try {
        sessionStorage.removeItem(key);
    } catch {
        // ignore
    }
}

export const LOGOUT_SIGNAL_KEY = 'stars_logout_signal';
export const LOGIN_SIGNAL_KEY = 'stars_login_signal';

export type LogoutScope = 'full' | 'portal_switch';

export interface LogoutSignal {
    employeeId: string;
    scope: LogoutScope;
    reason: string;
    at: number;
}

export interface LoginSignal {
    employeeId?: string;
    userId?: string;
    at: number;
}

/**
 * Broadcasts that an account has just signed in on this tab so any other open
 * tab signed in as a different account can immediately log itself out.
 */
export function emitLoginSignal(identity: { employeeId?: string; userId?: string }): void {
    if (typeof window === 'undefined') return;
    const employeeId = identity.employeeId?.trim() || '';
    const userId = identity.userId?.trim() || '';
    if (!employeeId && !userId) return;

    const signal: LoginSignal = {
        ...(employeeId ? { employeeId } : {}),
        ...(userId ? { userId } : {}),
        at: Date.now(),
    };
    try {
        localStorage.setItem(LOGIN_SIGNAL_KEY, JSON.stringify(signal));
    } catch {
        // ignore storage quota / access errors
    }
}

const REDIRECT_STORAGE_KEY = 'speedex_redirect_uri';

// Whitelist of allowed destination hosts to prevent open redirect vulnerabilities
const ALLOWED_HOSTNAMES = [
    'speedex-system.vercel.app',
    'localhost',
    '127.0.0.1',
];

/**
 * Validates whether a given URL is safe and belongs to an allowed origin.
 */
export function isValidRedirectUrl(url: string | null): boolean {
    if (!url) return false;
    try {
        const parsed = new URL(url);
        // Allow http for localhost/127.0.0.1 and speedex origins
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
            return false;
        }
        if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') {
            return true;
        }
        return ALLOWED_HOSTNAMES.some(allowed => parsed.hostname === allowed || parsed.hostname.endsWith(`.${allowed}`));
    } catch {
        return false;
    }
}

/**
 * Captures redirect_uri from URL query parameters (if present and valid) and persists it in sessionStorage.
 */
export function captureRedirectUriFromQuery(): string | null {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    const redirectParam = params.get('redirect_uri') || params.get('redirect_url') || params.get('return_to') || params.get('returnUrl');

    if (redirectParam && isValidRedirectUrl(redirectParam)) {
        sessionStorage.setItem(REDIRECT_STORAGE_KEY, redirectParam);
        return redirectParam;
    }
    return null;
}

/**
 * Retrieves any stored redirect URL from URL search query or sessionStorage.
 */
export function getStoredRedirectUri(): string | null {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    const fromQuery = params.get('redirect_uri') || params.get('redirect_url') || params.get('return_to') || params.get('returnUrl');
    if (fromQuery && isValidRedirectUrl(fromQuery)) {
        return fromQuery;
    }

    const stored = sessionStorage.getItem(REDIRECT_STORAGE_KEY);
    if (stored && isValidRedirectUrl(stored)) {
        return stored;
    }
    return null;
}

/**
 * Clears the stored redirect URL from sessionStorage.
 */
export function clearStoredRedirectUri(): void {
    if (typeof window === 'undefined') return;
    sessionStorage.removeItem(REDIRECT_STORAGE_KEY);
}

/**
 * Resolves the public website URL from stored redirect_uri or default domain.
 */
export function getPublicWebsiteUrl(): string {
    const stored = getStoredRedirectUri();
    if (stored) {
        try {
            const u = new URL(stored);
            return u.origin;
        } catch {
            return stored;
        }
    }
    if (typeof window !== 'undefined' && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
        return 'http://localhost:5173';
    }
    return 'https://speedex-system.vercel.app';
}

/**
 * Resolves the Speedex Central Login URL: stored redirect_uri origin, then a whitelisted
 * VITE_CENTRAL_LOGIN_URL override, then the localhost / production default.
 */
export function getCentralLoginUrl(): string {
    const stored = getStoredRedirectUri();
    if (stored) {
        try {
            const u = new URL(stored);
            return `${u.origin}/login`;
        } catch {
            // fallback
        }
    }
    const rawConfigured = import.meta.env.VITE_CENTRAL_LOGIN_URL;
    const configured = typeof rawConfigured === 'string' ? rawConfigured.trim() : '';
    if (isValidRedirectUrl(configured)) {
        return configured;
    }
    if (typeof window !== 'undefined' && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
        return 'http://localhost:5173/login';
    }
    return 'https://speedex-system.vercel.app/login';
}

/**
 * Resolves the Speedex Central Portal URL from stored redirect_uri or default portal URL.
 */
export function getSystemPortalUrl(): string {
    const stored = getStoredRedirectUri();
    if (stored) {
        try {
            const u = new URL(stored);
            if (u.pathname && (u.pathname.includes('portal') || u.pathname.length > 1)) {
                return stored;
            }
            return `${u.origin}/portal`;
        } catch {
            return stored;
        }
    }
    if (typeof window !== 'undefined' && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
        return 'http://localhost:5173/portal';
    }
    return 'https://speedex-system.vercel.app/portal';
}

/**
 * Navigates back to the Speedex Central Portal with current authentication payload so the user can reselect a subsystem.
 */
export function navigateToSystemPortal(): void {
    const portalUrl = getSystemPortalUrl();
    const token = getTabAuthItem('authToken') || '';
    const refreshToken = getTabAuthItem('refreshToken') || '';
    const role = getTabAuthItem('userRole') || getTabAuthItem('role') || '';
    const employeeId = getTabAuthItem('employeeId') || '';
    const employeeName = getTabAuthItem('employeeName') || '';

    if (token) {
        redirectToExternalPortal(portalUrl, {
            token,
            refreshToken,
            role,
            employeeId,
            employeeName,
        });
    } else {
        window.location.href = portalUrl;
    }
}

const AUTH_STORAGE_KEYS = [
    'authToken', 'refreshToken', 'userId', 'accountId', 'employeeId', 'employeeName',
    'firstName', 'middleName', 'lastName', 'suffix',
    'contactNumber', 'email', 'pendingEmail', 'role', 'userRole',
    'isPasswordChanged', 'hasAcceptedTerms', 'termsVersionAccepted',
    'allowedSystems',
];

export interface ClearAuthOptions {
    scope?: LogoutScope;
    reason?: string;
    /** When true, only clears this tab's sessionStorage and never touches localStorage or emits a logout signal. */
    tabOnly?: boolean;
}

/**
 * Clears this tab's auth session. `sessionStorage` is always cleared; shared
 * `localStorage` keys are only cleared when they still belong to this tab's
 * account (unless `tabOnly` is true), so logging out Account B never wipes
 * Account A's session in another tab. A cross-tab `stars_logout_signal` is
 * emitted only for full/forced logouts (never for `portal_switch` or `tabOnly`).
 * UI preferences are preserved.
 */
export function clearAuthStorage(options?: ClearAuthOptions): void {
    if (typeof window === 'undefined') return;
    const scope: LogoutScope = options?.scope ?? 'full';
    const tabOnly = options?.tabOnly === true;
    const ownerId = tabOnly ? '' : (getTabAuthItem('employeeId') || '');
    const sharedId = tabOnly ? '' : (localStorage.getItem('employeeId') || '');
    const ownsShared = !tabOnly && (!ownerId || !sharedId || ownerId === sharedId);

    AUTH_STORAGE_KEYS.forEach(k => {
        removeTabAuthItem(k);
        if (ownsShared) localStorage.removeItem(k);
    });
    clearStoredRedirectUri();

    if (!tabOnly && scope === 'full' && ownerId) {
        const signal: LogoutSignal = {
            employeeId: ownerId,
            scope,
            reason: options?.reason || 'logged_out',
            at: Date.now(),
        };
        try {
            localStorage.setItem(LOGOUT_SIGNAL_KEY, JSON.stringify(signal));
        } catch {
            // ignore
        }
    }
}

/**
 * Performs a complete logout across STARS and initiates Single Logout (SLO) with Speedex Central Portal.
 */
export async function performLogout(options?: { redirectToPortal?: boolean; fallbackUrl?: string; reason?: string }): Promise<void> {
    markVoluntaryLogout();
    const token = typeof window !== 'undefined' ? getTabAuthItem('authToken') : null;
    const reason = options?.reason || 'logged_out';
    const isForcedLogout = reason === 'inactivity' || reason === 'session_expired';

    const employeeIdToHandoff = typeof window !== 'undefined' ? (getTabAuthItem('employeeId') || '') : '';
    const allowedSystemsToHandoff = typeof window !== 'undefined' ? (getTabAuthItem('allowedSystems') || '') : '';
    const systemsList = allowedSystemsToHandoff
        .split(',')
        .map(s => s.trim().toUpperCase())
        .filter(Boolean);
    const isSingleSystem = (systemsList.length === 1 || (systemsList.length === 0 && employeeIdToHandoff !== '0000')) && employeeIdToHandoff !== '0000';

    const shouldRevokeServerSession = isSingleSystem || isForcedLogout || options?.redirectToPortal === false;

    if (token && shouldRevokeServerSession) {
        try {
            const logoutUrl = options?.reason
                ? `/api/Auth/logout?reason=${encodeURIComponent(options.reason)}`
                : '/api/Auth/logout';
            await api.post(logoutUrl, {}).catch(() => {});
        } catch {
            // non-fatal
        }
    }

    if (typeof window !== 'undefined') {
        const loginUrl = getCentralLoginUrl();
        const portalUrl = getSystemPortalUrl();

        const tokenToHandoff = getTabAuthItem('authToken') || '';
        const refreshTokenToHandoff = getTabAuthItem('refreshToken') || '';
        const roleToHandoff = getTabAuthItem('userRole') || getTabAuthItem('role') || '';
        const employeeNameToHandoff = getTabAuthItem('employeeName') || '';

        // Clear local subsystem auth/session storage. Voluntary multi-system return to
        // /portal is a portal switch and must not log out other tabs.
        const isPortalSwitch = !isForcedLogout && !isSingleSystem && options?.redirectToPortal !== false;
        clearAuthStorage({ scope: isPortalSwitch ? 'portal_switch' : 'full', reason });

        if (isForcedLogout) {
            // Force return to Central Login on actual session timeout
            window.location.href = `${loginUrl}?action=logout&reason=${encodeURIComponent(reason)}&system=stars`;
        } else if (isSingleSystem) {
            // Accounts tied to strictly ONE system must go directly to Central Login page upon logout
            window.location.href = `${loginUrl}?action=logout&reason=logged_out&system=stars`;
        } else if (options?.redirectToPortal !== false) {
            // Multi-system accounts (or superadmin 0000): Return to Central Landing Page (/portal) so user can switch systems
            if (tokenToHandoff) {
                redirectToExternalPortal(portalUrl, {
                    token: tokenToHandoff,
                    refreshToken: refreshTokenToHandoff,
                    role: roleToHandoff,
                    employeeId: employeeIdToHandoff,
                    employeeName: employeeNameToHandoff,
                    allowedSystems: allowedSystemsToHandoff,
                    system: 'stars',
                });
            } else {
                window.location.href = portalUrl;
            }
        } else {
            window.location.href = options?.fallbackUrl || '/';
        }
    }
}

export interface AuthHandoffPayload {
    token: string;
    refreshToken?: string;
    role?: string;
    employeeId?: string;
    employeeName?: string;
    allowedSystems?: string;
    system?: string;
}

/**
 * Redirects the browser to the external portal with authentication parameters passed via hash fragment:
 * `${redirect_uri}#token=${token}&refreshToken=${refreshToken}&role=${role}&employeeId=${employeeId}&employeeName=${encodeURIComponent(employeeName)}&system=${system}`
 */
export function redirectToExternalPortal(targetUrl: string, authData: AuthHandoffPayload): void {
    clearStoredRedirectUri();
    
    const token = authData.token || '';
    const refreshToken = authData.refreshToken || '';
    const role = authData.role || '';
    const employeeId = authData.employeeId || '';
    const employeeName = authData.employeeName || '';
    const allowedSystems = authData.allowedSystems || '';
    const system = authData.system || 'stars';

    // Strip existing hash fragment if any
    const baseTarget = targetUrl.split('#')[0];
    const hashFragment = `token=${encodeURIComponent(token)}&refreshToken=${encodeURIComponent(refreshToken)}&role=${encodeURIComponent(role)}&employeeId=${encodeURIComponent(employeeId)}&employeeName=${encodeURIComponent(employeeName)}${allowedSystems ? `&allowedSystems=${encodeURIComponent(allowedSystems)}` : ''}&system=${encodeURIComponent(system)}`;

    window.location.href = `${baseTarget}#${hashFragment}`;
}

export type NormalizedUserRole =
    | 'Manager'
    | 'Coordinator'
    | 'Dispatcher'
    | 'Encoder'
    | 'Courier'
    | 'Accountant';

/**
 * Normalizes role variations to canonical STARS roles.
 */
export function normalizeRole(role: string): NormalizedUserRole | '' {
    if (!role) return '';
    const clean = role.toLowerCase().trim().replace(/[\s_-]+/g, '');
    const map: Record<string, NormalizedUserRole> = {
        manager: 'Manager',
        admin: 'Manager',
        systemadmin: 'Manager',
        sysadmin: 'Manager',
        coordinator: 'Coordinator',
        opadmin: 'Coordinator',
        operationsadmin: 'Coordinator',
        dispatcher: 'Dispatcher',
        encoder: 'Encoder',
        courier: 'Courier',
        driver: 'Courier',
        rider: 'Courier',
        accountant: 'Accountant',
        finance: 'Accountant',
    };
    return map[clean] ?? (role as NormalizedUserRole);
}

/**
 * Role-to-dashboard routes for STARS
 */
export const dashboardRoutes: Record<string, string> = {
    Manager: '/SystemAdmin_Dashboard',
    Coordinator: '/OpAdmin_Dashboard',
    Dispatcher: '/OpEmployee_Dashboard',
    Encoder: '/OpEmployee_Dashboard',
    Courier: '/OpEmployee_Dashboard',
    Driver: '/OpEmployee_Dashboard',
    Rider: '/OpEmployee_Dashboard',
    Accountant: '/OpEmployee_Dashboard',
};

/**
 * Resolves the destination dashboard URL for a given role.
 */
export function getDashboardRoute(role?: string): string {
    if (!role) return '/';
    const normalized = normalizeRole(role);
    return (normalized && dashboardRoutes[normalized]) || dashboardRoutes[role] || '/OpEmployee_Dashboard';
}

export interface IncomingAuthResult {
    authenticated: boolean;
    token?: string;
    refreshToken?: string;
    role?: string;
    employeeId?: string;
    employeeName?: string;
    targetRoute?: string;
}

/**
 * Inspects incoming URL (search query parameters and hash fragment) to see if authentication
 * credentials were provided during SSO handshake from Speedex Central Portal.
 *
 * If credentials are present:
 * - Saves token, refreshToken, role, employeeId, and employeeName into localStorage
 * - Cleans the URL query/hash from the address bar using `window.history.replaceState(null, '', window.location.pathname)`
 * - Returns authenticated status and target role-based route.
 */
export function bootstrapIncomingAuth(): IncomingAuthResult {
    if (typeof window === 'undefined') return { authenticated: false };

    // Explicitly bypass token extraction if the user is visiting a public token-consuming page
    const pathname = (window.location.pathname || '').toLowerCase();
    if (
        pathname.includes('/verify-email') ||
        pathname.includes('/reset-password') ||
        pathname.includes('/resetpassword') ||
        pathname.includes('/set-password') ||
        pathname.includes('/forgotpassword') ||
        pathname.includes('/account_locked')
    ) {
        return { authenticated: false };
    }

    const searchParams = new URLSearchParams(window.location.search);
    const hash = window.location.hash.startsWith('#') ? window.location.hash.substring(1) : window.location.hash;
    const hashParams = new URLSearchParams(hash);

    const getParam = (...keys: string[]): string | null => {
        for (const k of keys) {
            const val = hashParams.get(k) ?? searchParams.get(k);
            if (val !== null && val !== undefined && val !== '') return val;
        }
        return null;
    };

    const token = getParam('token', 'authToken', 'accessToken', 'access_token');
    if (!token) return { authenticated: false };

    const refreshToken = getParam('refreshToken', 'refresh_token') || '';
    let role = getParam('role', 'userRole', 'roles') || '';
    const employeeId = getParam('employeeId', 'employeeNumber', 'userId', 'id') || '';
    const employeeNameRaw = getParam('employeeName', 'name', 'fullName', 'userName') || '';
    const rawAllowedSystems = getParam('allowedSystems', 'allowed_systems', 'systems', 'targetSystems');
    const allowedSystems = rawAllowedSystems ? rawAllowedSystems.trim() : '';

    // Role (when not provided) and userId come from the JWT payload. Storing userId now keeps the
    // per-user login-alert key stable instead of switching from employeeId once /api/Auth/me loads.
    let userId = '';
    if (token.includes('.')) {
        try {
            const b64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
            const padded = b64.padEnd(b64.length + (4 - (b64.length % 4)) % 4, '=');
            const payload = JSON.parse(atob(padded));
            if (!role) {
                role = payload['http://schemas.microsoft.com/ws/2008/06/identity/claims/role'] || payload.role || payload.roles || '';
            }
            const rawUserId = payload['http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier'] ?? payload.nameid ?? payload.sub;
            if (typeof rawUserId === 'string' || typeof rawUserId === 'number') userId = String(rawUserId);
        } catch {
            // ignore decoding error
        }
    }

    const normalizedRole = normalizeRole(role) || role;
    let employeeName = employeeNameRaw;
    try {
        employeeName = decodeURIComponent(employeeNameRaw);
    } catch {
        // Keep raw if already decoded or malformed
    }

    // Fresh SSO entry starts a clean per-tab session so no stale account data leaks in
    AUTH_STORAGE_KEYS.forEach(removeTabAuthItem);

    // Save credentials (per-tab sessionStorage + localStorage fallback)
    setTabAuthItem('authToken', token);
    if (refreshToken) {
        setTabAuthItem('refreshToken', refreshToken);
    }
    if (normalizedRole) {
        setTabAuthItem('userRole', normalizedRole);
        setTabAuthItem('role', normalizedRole);
    }
    if (employeeId) {
        setTabAuthItem('employeeId', employeeId);
    }
    if (userId) {
        setTabAuthItem('userId', userId);
        setTabAuthItem('accountId', userId);
    }
    if (employeeName) {
        setTabAuthItem('employeeName', employeeName);
    }
    if (allowedSystems) {
        setTabAuthItem('allowedSystems', allowedSystems);
    }
    setTabAuthItem('isPasswordChanged', 'true');
    setTabAuthItem('hasAcceptedTerms', 'true');
    setTabAuthItem('termsVersionAccepted', 'v1.0');

    // Notify other tabs so any tab signed in as a different account logs out automatically
    emitLoginSignal({ employeeId, userId });

    // Clean the URL query/hash from the address bar as required
    window.history.replaceState(null, '', window.location.pathname);

    const targetRoute = getDashboardRoute(normalizedRole);

    return {
        authenticated: true,
        token,
        refreshToken,
        role: normalizedRole,
        employeeId,
        employeeName,
        allowedSystems,
        targetRoute,
    };
}

/**
 * Backward compatibility alias for bootstrapIncomingAuth
 */
export const bootstrapIncomingAuthHash = bootstrapIncomingAuth;
