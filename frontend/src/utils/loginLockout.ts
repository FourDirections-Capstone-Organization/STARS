import { useEffect, useState } from 'react';

/** Backend code for a temporary, self-expiring login lockout (HTTP 429). */
export const AUTH_LOCKED_OUT = 'AUTH_LOCKED_OUT';

const STORAGE_PREFIX = 'starsLoginLockout:';
const DEFAULT_RETRY_AFTER_SECONDS = 60;

export interface LoginLockout {
    /** Epoch ms at which the lockout ends (client clock). */
    deadlineMs: number;
    tier: number | null;
    durationMinutes: number | null;
}

function toFiniteNumber(value: unknown): number | null {
    const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
    return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

/**
 * Deadline from the server's relative retryAfterSeconds (preferred: immune to client clock skew),
 * then the absolute lockoutEndUtc, then a short fallback.
 */
export function computeLockoutDeadlineMs(retryAfterSeconds?: unknown, lockoutEndUtc?: unknown, now = Date.now()): number {
    const seconds = toFiniteNumber(retryAfterSeconds);
    if (seconds !== null && seconds > 0) return now + seconds * 1000;
    if (typeof lockoutEndUtc === 'string' && lockoutEndUtc) {
        const parsed = new Date(lockoutEndUtc).getTime();
        if (Number.isFinite(parsed) && parsed > now) return parsed;
    }
    return now + DEFAULT_RETRY_AFTER_SECONDS * 1000;
}

/** "...temporarily locked for 15 minutes (Tier 1)..." -> 15 */
function parseDurationMinutes(message: unknown): number | null {
    if (typeof message !== 'string') return null;
    const match = message.match(/locked for (\d+) minutes?/i);
    return match ? Number(match[1]) : null;
}

/**
 * Reads a temporary lockout from a login response body (and optional Retry-After header).
 * Returns null unless the body carries code AUTH_LOCKED_OUT.
 */
export function parseLoginLockout(body: any, retryAfterHeader?: unknown, now = Date.now()): LoginLockout | null {
    const code = body?.code ?? body?.Code;
    if (code !== AUTH_LOCKED_OUT) return null;
    const tier = toFiniteNumber(body?.lockoutTier ?? body?.LockoutTier);
    return {
        deadlineMs: computeLockoutDeadlineMs(
            body?.retryAfterSeconds ?? body?.RetryAfterSeconds ?? retryAfterHeader,
            body?.lockoutEndUtc ?? body?.LockoutEndUtc,
            now,
        ),
        tier: tier !== null && tier > 0 ? tier : null,
        durationMinutes: parseDurationMinutes(body?.message ?? body?.Message),
    };
}

export function lockoutSecondsLeft(deadlineMs: number, now = Date.now()): number {
    return Math.max(0, Math.ceil((deadlineMs - now) / 1000));
}

export function formatCountdown(totalSeconds: number): string {
    const safe = Math.max(0, Math.floor(totalSeconds));
    const m = Math.floor(safe / 60);
    const s = safe % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function storageKey(identifier: string): string {
    return STORAGE_PREFIX + identifier.trim().toLowerCase();
}

/** Persists the lockout per identifier in sessionStorage so a page refresh keeps the countdown. */
export function saveLoginLockout(identifier: string, lockout: LoginLockout): void {
    if (!identifier.trim()) return;
    try {
        sessionStorage.setItem(storageKey(identifier), JSON.stringify(lockout));
    } catch {
        // Storage unavailable (private mode / quota): the countdown still works for this page view.
    }
}

/** Returns the stored, still-active lockout for the identifier; expired entries are removed. */
export function readLoginLockout(identifier: string, now = Date.now()): LoginLockout | null {
    if (!identifier.trim()) return null;
    try {
        const raw = sessionStorage.getItem(storageKey(identifier));
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Partial<LoginLockout>;
        const deadlineMs = toFiniteNumber(parsed?.deadlineMs);
        if (deadlineMs === null || deadlineMs <= now) {
            sessionStorage.removeItem(storageKey(identifier));
            return null;
        }
        return {
            deadlineMs,
            tier: toFiniteNumber(parsed.tier),
            durationMinutes: toFiniteNumber(parsed.durationMinutes),
        };
    } catch {
        return null;
    }
}

export function clearLoginLockout(identifier: string): void {
    if (!identifier.trim()) return;
    try {
        sessionStorage.removeItem(storageKey(identifier));
    } catch {
        // ignore
    }
}

/**
 * Seconds left until deadlineMs (0 when there is none). Computed from the clock on every render, so it is
 * never stale; a 1 s tick re-renders until the deadline passes, then stops. No network polling.
 */
export function useLockoutCountdown(deadlineMs: number | null): number {
    const [, setTick] = useState(0);

    useEffect(() => {
        if (!deadlineMs || lockoutSecondsLeft(deadlineMs) === 0) return;
        const timer = setInterval(() => {
            setTick((t) => t + 1);
            if (lockoutSecondsLeft(deadlineMs) === 0) clearInterval(timer);
        }, 1000);
        return () => clearInterval(timer);
    }, [deadlineMs]);

    return deadlineMs ? lockoutSecondsLeft(deadlineMs) : 0;
}
