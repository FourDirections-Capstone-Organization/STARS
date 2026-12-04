import { useEffect } from 'react';
import {
    LOGOUT_SIGNAL_KEY,
    clearAuthStorage,
    getCentralLoginUrl,
    getTabAuthItem,
    type LogoutSignal,
} from './authRedirect';

/**
 * Cross-tab logout sync. Reacts ONLY to `stars_logout_signal` with
 * `scope === 'full'` for the SAME account (employeeId) as this tab. Different
 * accounts and multi-system portal switches are ignored, so a Manager in Tab 1
 * is never logged out by an Encoder logging out in Tab 2. A matching signal
 * redirects to Central Login, never to STARS' own `/` login page.
 */
export function useAuthSync() {
    useEffect(() => {
        const handleStorageChange = (e: StorageEvent) => {
            if (e.key !== LOGOUT_SIGNAL_KEY || !e.newValue) return;

            let signal: Partial<LogoutSignal>;
            try {
                signal = JSON.parse(e.newValue);
            } catch {
                return;
            }
            if (signal.scope !== 'full') return;

            const mine = getTabAuthItem('employeeId') || '';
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
