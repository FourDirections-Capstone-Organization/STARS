import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import {
    LOGOUT_SIGNAL_KEY,
    clearAuthStorage,
    getTabAuthItem,
    setTabAuthItem,
} from '../components/Auth/authRedirect';
import { useAuthSync } from '../components/Auth/useAuthSync';

/** Simulates the `storage` event the browser fires in OTHER tabs. */
function fireSignal(signal: Record<string, unknown>) {
    window.dispatchEvent(
        new StorageEvent('storage', { key: LOGOUT_SIGNAL_KEY, newValue: JSON.stringify(signal) })
    );
}

describe('STARS per-tab session isolation & scoped cross-tab logout', () => {
    let hrefSetter: ReturnType<typeof vi.fn>;
    const originalLocation = window.location;

    beforeEach(() => {
        localStorage.clear();
        sessionStorage.clear();
        hrefSetter = vi.fn();
        Object.defineProperty(window, 'location', {
            configurable: true,
            value: {
                get href() { return 'http://localhost/'; },
                set href(v: string) { hrefSetter(v); },
                pathname: '/SystemAdmin_Dashboard',
                search: '',
                hash: '',
                hostname: 'localhost',
            },
        });
    });

    afterEach(() => {
        Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
    });

    it('getTabAuthItem prefers sessionStorage and snapshots localStorage fallback', () => {
        localStorage.setItem('authToken', 'shared');
        expect(getTabAuthItem('authToken')).toBe('shared');
        expect(sessionStorage.getItem('authToken')).toBe('shared');

        sessionStorage.setItem('authToken', 'mine');
        localStorage.setItem('authToken', 'other-tab');
        expect(getTabAuthItem('authToken')).toBe('mine');
    });

    it('setTabAuthItem writes per-tab and mirrors to localStorage', () => {
        setTabAuthItem('employeeId', '1001');
        expect(sessionStorage.getItem('employeeId')).toBe('1001');
        expect(localStorage.getItem('employeeId')).toBe('1001');
    });

    it('clearAuthStorage does not wipe localStorage owned by another account', () => {
        sessionStorage.setItem('employeeId', '2002'); // this tab = Encoder
        sessionStorage.setItem('authToken', 'encoder-token');
        localStorage.setItem('employeeId', '1001'); // shared = Manager (last writer)
        localStorage.setItem('authToken', 'manager-token');

        clearAuthStorage({ scope: 'full', reason: 'logged_out' });

        expect(sessionStorage.getItem('authToken')).toBeNull();
        expect(localStorage.getItem('authToken')).toBe('manager-token');
        expect(localStorage.getItem('employeeId')).toBe('1001');
    });

    it('portal_switch logout emits no cross-tab signal; full logout does', () => {
        setTabAuthItem('employeeId', '2002');
        clearAuthStorage({ scope: 'portal_switch' });
        expect(localStorage.getItem(LOGOUT_SIGNAL_KEY)).toBeNull();

        setTabAuthItem('employeeId', '2002');
        clearAuthStorage({ scope: 'full', reason: 'inactivity' });
        const sig = JSON.parse(localStorage.getItem(LOGOUT_SIGNAL_KEY)!);
        expect(sig).toMatchObject({ employeeId: '2002', scope: 'full', reason: 'inactivity' });
    });

    it('Tab 1 (Manager) stays logged in when Tab 2 (Encoder) logs out — full logout', () => {
        sessionStorage.setItem('employeeId', '1001');
        sessionStorage.setItem('authToken', 'manager-token');
        renderHook(() => useAuthSync());

        fireSignal({ employeeId: '2002', scope: 'full', reason: 'logged_out', at: 1 });

        expect(hrefSetter).not.toHaveBeenCalled();
        expect(sessionStorage.getItem('authToken')).toBe('manager-token');
    });

    it('Tab 1 (Manager) stays logged in on a portal_switch signal', () => {
        sessionStorage.setItem('employeeId', '1001');
        sessionStorage.setItem('authToken', 'manager-token');
        renderHook(() => useAuthSync());

        fireSignal({ employeeId: '1001', scope: 'portal_switch', reason: 'logged_out', at: 1 });
        // legacy raw authToken removal must also be ignored
        window.dispatchEvent(new StorageEvent('storage', { key: 'authToken', newValue: null }));

        expect(hrefSetter).not.toHaveBeenCalled();
        expect(sessionStorage.getItem('authToken')).toBe('manager-token');
    });

    it('same-account full logout redirects Tab 1 to Central Login, never STARS "/"', () => {
        sessionStorage.setItem('employeeId', '1001');
        sessionStorage.setItem('authToken', 'manager-token');
        renderHook(() => useAuthSync());

        fireSignal({ employeeId: '1001', scope: 'full', reason: 'inactivity', at: 2 });

        expect(hrefSetter).toHaveBeenCalledTimes(1);
        const url = hrefSetter.mock.calls[0][0] as string;
        expect(url).toContain('/login?action=logout&reason=inactivity&system=stars');
        expect(url).not.toBe('/');
        expect(sessionStorage.getItem('authToken')).toBeNull();
    });
});
