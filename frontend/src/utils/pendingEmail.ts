import { setTabAuthItem } from '../components/Auth/authRedirect';

/**
 * Verify-before-switch email changes: the server keeps `email` on the verified address and holds the
 * requested one in `pendingEmail` until its link is redeemed. The UI shows what the server returns.
 */
export interface EmailState {
    email?: string | null;
    pendingEmail?: string | null;
}

export const sameEmail = (a?: string | null, b?: string | null) =>
    (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();

/**
 * Toast text for a save that sent a verification link, or null when none was sent. A new pending address
 * means a verified account's change; a changed `email` with nothing pending is an unverified account's
 * corrected address (the server updates those directly).
 */
export function emailChangeNotice(saved: EmailState | null | undefined, before: EmailState): string | null {
    if (!saved) return null;
    if (saved.pendingEmail && !sameEmail(saved.pendingEmail, before.pendingEmail)) {
        return `Verification email sent to ${saved.pendingEmail}. Notifications will remain on ${saved.email} until verified.`;
    }
    if (!saved.pendingEmail && saved.email && before.email && !sameEmail(saved.email, before.email)) {
        return `Verification email sent to ${saved.email}.`;
    }
    return null;
}

/** Keeps this tab's cached email state in step with a login, /me or save response. */
export function storeEmailState(state: EmailState) {
    if (state.email) setTabAuthItem('email', state.email);
    setTabAuthItem('pendingEmail', state.pendingEmail ?? '');
}
