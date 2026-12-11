import { useEffect } from 'react';
import {
    LOGIN_SIGNAL_KEY,
    LOGOUT_SIGNAL_KEY,
    clearAuthStorage,
    getCentralLoginUrl,
    getTabAuthItem,
    type LoginSignal,
    type LogoutSignal,
} from './authRedirect';

function readOwnSessionItem(key: string): string {
    try {
        return (sessionStorage.getItem(key) || '').trim();
    } catch {
        return '';
    }
}

/**
 * Cross-tab auth sync:
 * 1. Reacts to `stars_logout_signal` with `scope === 'full'` for the SAME account
 *    (employeeId) as this tab.
 * 2. Reacts to `stars_login_signal` when a DIFFERENT account signs in on another
 *    tab, automatically logging out this tab's previous account without touching
 *    the new account's shared `localStorage` session.
 */
export function useAuthSync() {
    useEffect(() => {
        // Snapshot this tab's identity into sessionStorage while it owns the session,
        // before another tab can overwrite localStorage with a different account.
        getTabAuthItem('authToken');
        getTabAuthItem('employeeId');
        getTabAuthItem('userId');

        const handleStorageChange = (e: StorageEvent) => {
            if (!e.newValue) return;

            if (e.key === LOGIN_SIGNAL_KEY) {
                let signal: Partial<LoginSignal>;
                try {
                    signal = JSON.parse(e.newValue);
                } catch {
                    return;
                }

                // Only log out tabs that currently hold an active session in sessionStorage.
                const myToken = readOwnSessionItem('authToken');
                if (!myToken) return;

                const myEmployeeId = readOwnSessionItem('employeeId').toLowerCase();
                const myUserId = readOwnSessionItem('userId').toLowerCase();
                const incomingEmployeeId = (signal.employeeId || '').trim().toLowerCase();
                const incomingUserId = (signal.userId || '').trim().toLowerCase();

                const differentByEmployeeId = Boolean(myEmployeeId && incomingEmployeeId && myEmployeeId !== incomingEmployeeId);
                const differentByUserId = Boolean(!differentByEmployeeId && !(myEmployeeId && incomingEmployeeId) && myUserId && incomingUserId && myUserId !== incomingUserId);

                if (!differentByEmployeeId && !differentByUserId) return;

                // Clear ONLY this tab's sessionStorage so the newly signed-in account in localStorage stays intact.
                clearAuthStorage({ scope: 'portal_switch', tabOnly: true });
                window.location.href = `${getCentralLoginUrl()}?action=logout&reason=account_switched&system=stars`;
                return;
            }

            if (e.key !== LOGOUT_SIGNAL_KEY) return;

            let signal: Partial<LogoutSignal>;
            try {
                signal = JSON.parse(e.newValue);
            } catch {
                return;
            }
            if (signal.scope !== 'full') return;

            const mine = readOwnSessionItem('employeeId') || getTabAuthItem('employeeId') || '';
            if (!mine || !signal.employeeId || signal.employeeId !== mine) return;

            const reason = signal.reason || 'logged_out';
            // Tab-local cleanup only; the originating tab already emitted the signal.
            clearAuthStorage({ scope: 'portal_switch' });
            window.location.href = `${getCentralLoginUrl()}?action=logout&reason=${encodeURIComponent(reason)}&system=stars`;
        };

        window.addEventListener('storage', handleStorageChange);
        return () => window.removeEventListener('storage', handleStorageChange);
    }, []);
}
