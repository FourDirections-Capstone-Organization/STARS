import type { AxiosRequestConfig } from 'axios';

/**
 * Request config for /api/Auth/* calls that carry the first-party `HttpOnly`
 * trusted-device cookie (`__Host-stars_mfa_device`).
 *
 * `baseURL: ''` forces a same-origin request: Vercel rewrites `/api/*` to the
 * STARS backend in production and the Vite dev server proxies it locally, so
 * the browser treats the cookie as first-party (no third-party cookie blocking)
 * while `SameSite=Lax` stays intact.
 */
export const authCookieConfig: AxiosRequestConfig = {
    baseURL: '',
    withCredentials: true,
};
