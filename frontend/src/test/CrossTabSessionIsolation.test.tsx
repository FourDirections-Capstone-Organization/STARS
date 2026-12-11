import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import {
    LOGIN_SIGNAL_KEY,
    LOGOUT_SIGNAL_KEY,
    clearAuthStorage,
    emitLoginSignal,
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

function fireLoginSignal(signal: Record<string, unknown>) {
    window.dispatchEvent(
        new StorageEvent('storage', { key: LOGIN_SIGNAL_KEY, newValue: JSON.stringify(signal) })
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

    it('emitLoginSignal broadcasts the signed-in account identity via localStorage', () => {
        emitLoginSignal({ employeeId: '2002', userId: 'uid-2002' });
        const raw = localStorage.getItem(LOGIN_SIGNAL_KEY);
        expect(raw).not.toBeNull();
        expect(JSON.parse(raw!)).toMatchObject({ employeeId: '2002', userId: 'uid-2002' });
    });

    it('Tab 1 automatically logs out when a different account logs in on Tab 2 without wiping Tab 2 localStorage', () => {
        sessionStorage.setItem('employeeId', '1001');
        sessionStorage.setItem('authToken', 'manager-token');
        // Tab 2 has already written Account B into localStorage before emitting the login signal
        localStorage.setItem('employeeId', '2002');
        localStorage.setItem('authToken', 'encoder-token');

        renderHook(() => useAuthSync());

        fireLoginSignal({ employeeId: '2002', userId: 'uid-2002', at: Date.now() });

        expect(hrefSetter).toHaveBeenCalledTimes(1);
        const url = hrefSetter.mock.calls[0][0] as string;
        expect(url).toContain('/login?action=logout&reason=account_switched&system=stars');
        // Tab 1's sessionStorage is cleared
        expect(sessionStorage.getItem('authToken')).toBeNull();
        expect(sessionStorage.getItem('employeeId')).toBeNull();
        // Tab 2's shared localStorage session is preserved and no logout signal was emitted
        expect(localStorage.getItem('authToken')).toBe('encoder-token');
        expect(localStorage.getItem('employeeId')).toBe('2002');
        expect(localStorage.getItem(LOGOUT_SIGNAL_KEY)).toBeNull();
    });

    it('Tab 1 automatically logs out on different userId when employeeId is absent', () => {
        sessionStorage.setItem('userId', 'uid-1001');
        sessionStorage.setItem('authToken', 'manager-token');
        localStorage.setItem('userId', 'uid-2002');
        localStorage.setItem('authToken', 'encoder-token');

        renderHook(() => useAuthSync());

        fireLoginSignal({ userId: 'uid-2002', at: Date.now() });

        expect(hrefSetter).toHaveBeenCalledTimes(1);
        expect(sessionStorage.getItem('authToken')).toBeNull();
        expect(localStorage.getItem('authToken')).toBe('encoder-token');
    });

    it('Tab 1 stays logged in when the SAME account logs in on Tab 2', () => {
        sessionStorage.setItem('employeeId', '1001');
        sessionStorage.setItem('authToken', 'manager-token');

        renderHook(() => useAuthSync());

        fireLoginSignal({ employeeId: '1001', userId: 'uid-1001', at: Date.now() });

        expect(hrefSetter).not.toHaveBeenCalled();
        expect(sessionStorage.getItem('authToken')).toBe('manager-token');
    });

    it('unauthenticated tab does not redirect when another tab logs in', () => {
        renderHook(() => useAuthSync());

        fireLoginSignal({ employeeId: '2002', at: Date.now() });

        expect(hrefSetter).not.toHaveBeenCalled();
    });
});
