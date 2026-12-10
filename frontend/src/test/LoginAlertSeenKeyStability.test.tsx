import { describe, it, expect, beforeEach } from 'vitest';
import { bootstrapIncomingAuth, clearAuthStorage, getTabAuthItem, setTabAuthItem } from '../components/Auth/authRedirect';
import { getLoginAlertSeenKey, markLoginAlertSeen } from '../components/Auth/useSessionTimeout';

const NAME_ID = 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier';
const ROLE = 'http://schemas.microsoft.com/ws/2008/06/identity/claims/role';

const USER_ID = '3f2b8c1e-7d4a-4c55-9a0e-1b2c3d4e5f60';

/** Unsigned JWT-shaped token: the client only decodes the payload. */
function jwt(payload: Record<string, unknown>): string {
    const enc = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    return `${enc({ alg: 'HS256', typ: 'JWT' })}.${enc(payload)}.signature`;
}

function enterViaSso(token: string, extra = 'employeeId=0000&role=Manager') {
    window.history.replaceState(null, '', `/?token=${token}&${extra}`);
    return bootstrapIncomingAuth();
}

describe('Login alert seen-key stays stable across the SSO handoff (EC-10)', () => {
    beforeEach(() => {
        clearAuthStorage();
        sessionStorage.clear();
        localStorage.clear();
        window.history.replaceState(null, '', '/');
    });

    it('stores the userId from the JWT name identifier claim at bootstrap', () => {
        const result = enterViaSso(jwt({ [NAME_ID]: USER_ID, [ROLE]: 'Manager' }));

        expect(result.authenticated).toBe(true);
        expect(getTabAuthItem('userId')).toBe(USER_ID);
        expect(getTabAuthItem('accountId')).toBe(USER_ID);
        expect(getTabAuthItem('employeeId')).toBe('0000');
    });

    it('keeps the same key before and after /api/Auth/me writes the same userId', () => {
        enterViaSso(jwt({ [NAME_ID]: USER_ID }));
        const beforeMe = getLoginAlertSeenKey();

        // What the dashboards do once GET /api/Auth/me answers
        setTabAuthItem('userId', USER_ID);
        const afterMe = getLoginAlertSeenKey();

        expect(beforeMe).toBe(`stars_seen_login_alert_${USER_ID}`);
        expect(afterMe).toBe(beforeMe);
    });

    it('falls back to the nameid and sub claims', () => {
        enterViaSso(jwt({ nameid: 'from-nameid' }), 'role=Manager');
        expect(getTabAuthItem('userId')).toBe('from-nameid');

        clearAuthStorage();
        sessionStorage.clear();
        localStorage.clear();
        enterViaSso(jwt({ sub: 'from-sub' }), 'role=Manager');
        expect(getTabAuthItem('userId')).toBe('from-sub');
    });

    it('still reads the role from the token when it is not in the URL', () => {
        const result = enterViaSso(jwt({ [NAME_ID]: USER_ID, [ROLE]: 'Coordinator' }), 'employeeId=CRD001');

        expect(result.authenticated).toBe(true);
        expect(result.targetRoute).toBe('/OpAdmin_Dashboard');
    });

    it('does not invent a userId when the token is opaque or carries no id claim', () => {
        enterViaSso('opaque-token-without-dots');
        expect(getTabAuthItem('userId')).toBeNull();
        expect(getLoginAlertSeenKey()).toBe('stars_seen_login_alert_0000');

        clearAuthStorage();
        sessionStorage.clear();
        localStorage.clear();
        enterViaSso(jwt({ [ROLE]: 'Manager' }));
        expect(getTabAuthItem('userId')).toBeNull();
    });

    it('survives a malformed token payload without breaking the sign-in', () => {
        const result = enterViaSso('aaa.%%%not-base64%%%.bbb', 'employeeId=MGR001&role=Manager');

        expect(result.authenticated).toBe(true);
        expect(getTabAuthItem('userId')).toBeNull();
        expect(getTabAuthItem('employeeId')).toBe('MGR001');
    });

    it('a sign-in alert marked seen under the userId is found by the key after bootstrap', () => {
        enterViaSso(jwt({ [NAME_ID]: USER_ID }));
        markLoginAlertSeen('own-alert');

        expect(localStorage.getItem(`stars_seen_login_alert_${USER_ID}`)).toBe('own-alert');
        expect(localStorage.getItem('stars_seen_login_alert_0000')).toBeNull();
    });
});
