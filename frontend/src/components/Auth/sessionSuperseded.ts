import { getCentralLoginUrl } from './authRedirect';

export const SESSION_SUPERSEDED_COUNTDOWN_SECONDS = 10;

type SupersededHandler = (message?: string) => void;

let activeHandler: SupersededHandler | null = null;
let isHandlingSuperseded = false;

export function registerSessionSupersededHandler(handler: SupersededHandler | null): void {
    activeHandler = handler;
    if (!handler) {
        isHandlingSuperseded = false;
    }
}

export function redirectForSessionSuperseded(): void {
    isHandlingSuperseded = false;
    localStorage.clear();
    window.location.href = `${getCentralLoginUrl()}?action=logout&reason=session_superseded&system=stars`;
}

export function notifySessionSuperseded(message?: string): void {
    if (activeHandler) {
        if (isHandlingSuperseded) return;
        isHandlingSuperseded = true;
        activeHandler(message);
        return;
    }
    redirectForSessionSuperseded();
}
