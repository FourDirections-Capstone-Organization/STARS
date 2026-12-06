import React, { useCallback, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Smartphone, Loader2, Copy, Check, AlertCircle, ShieldCheck, ShieldOff } from 'lucide-react';
import api from '../../api';
import './AuthenticatorSetupCard.css';

interface TotpStatus {
    isEnabled: boolean;
    enrolledAt?: string | null;
    issuer?: string;
}

interface TotpSetup {
    manualEntryKey: string;
    otpauthUri: string;
    issuer: string;
    accountName: string;
    digits: number;
    periodSeconds: number;
}

type Mode = 'idle' | 'password' | 'pair' | 'disable';

const CODE_LENGTH = 6;

/** Groups the Base32 key in blocks of four (e.g. "JBSW Y3DP ...") for easier manual entry. */
export function formatSetupKey(key: string): string {
    return key.replace(/\s+/g, '').replace(/(.{4})/g, '$1 ').trim();
}

function errorMessage(err: any, fallback: string): string {
    const body = err?.response?.data;
    return body?.message ?? body?.Message ?? fallback;
}

function digitsOnly(value: string): string {
    return value.replace(/\D/g, '').slice(0, CODE_LENGTH);
}

/**
 * Self-service authenticator app (RFC 6238 TOTP) enrollment, shared by every dashboard's Profile → Security section.
 * The QR code is rendered locally; the secret is held only in component state and wiped on confirm/cancel/unmount.
 */
export default function AuthenticatorSetupCard() {
    const [status, setStatus] = useState<TotpStatus | null>(null);
    const [loadFailed, setLoadFailed] = useState(false);
    const [mode, setMode] = useState<Mode>('idle');
    const [password, setPassword] = useState('');
    const [code, setCode] = useState('');
    const [setup, setSetup] = useState<TotpSetup | null>(null);
    const [qrDataUrl, setQrDataUrl] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const [copied, setCopied] = useState(false);

    const loadStatus = useCallback(async () => {
        try {
            const res = await api.get<any>('/api/Auth/mfa/totp/status');
            setStatus(res.data?.data ?? res.data);
            setLoadFailed(false);
        } catch {
            setLoadFailed(true);
        }
    }, []);

    useEffect(() => { void loadStatus(); }, [loadStatus]);

    const reset = useCallback(() => {
        setMode('idle');
        setPassword('');
        setCode('');
        setSetup(null);
        setQrDataUrl('');
        setError('');
        setCopied(false);
    }, []);

    const handleBeginSetup = async (e: React.FormEvent) => {
        e.preventDefault();
        if (busy) return;
        if (!password) { setError('Enter your current password.'); return; }
        setBusy(true);
        setError('');
        try {
            const res = await api.post<any>('/api/Auth/mfa/totp/setup', { currentPassword: password });
            const d: TotpSetup = res.data?.data ?? res.data;
            const dataUrl = await QRCode.toDataURL(d.otpauthUri, { errorCorrectionLevel: 'M', margin: 1, width: 192 });
            setSetup(d);
            setQrDataUrl(dataUrl);
            setPassword('');
            setCode('');
            setMode('pair');
            setNotice('');
        } catch (err: any) {
            setError(errorMessage(err, 'Unable to start authenticator setup. Please try again.'));
        } finally {
            setBusy(false);
        }
    };

    const handleConfirm = async (e: React.FormEvent) => {
        e.preventDefault();
        if (busy) return;
        if (code.length !== CODE_LENGTH) { setError(`Enter the ${CODE_LENGTH}-digit code from your app.`); return; }
        setBusy(true);
        setError('');
        try {
            await api.post('/api/Auth/mfa/totp/confirm', { code });
            reset();
            setNotice('Authenticator app enabled. You can now use it when signing in.');
            await loadStatus();
        } catch (err: any) {
            setCode('');
            setError(errorMessage(err, 'Invalid code. Please try again.'));
        } finally {
            setBusy(false);
        }
    };

    const handleDisable = async (e: React.FormEvent) => {
        e.preventDefault();
        if (busy) return;
        if (!password || code.length !== CODE_LENGTH) {
            setError(`Enter your password and the current ${CODE_LENGTH}-digit code.`);
            return;
        }
        setBusy(true);
        setError('');
        try {
            await api.post('/api/Auth/mfa/totp/disable', { currentPassword: password, code });
            reset();
            setNotice('Authenticator app disabled. Sign-ins will use email codes.');
            await loadStatus();
        } catch (err: any) {
            setCode('');
            setError(errorMessage(err, 'Unable to disable the authenticator app. Please try again.'));
        } finally {
            setBusy(false);
        }
    };

    const handleCopy = async () => {
        if (!setup) return;
        try {
            await navigator.clipboard.writeText(setup.manualEntryKey);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 2000);
        } catch {
            // Clipboard unavailable: the key stays visible for manual copy.
        }
    };

    const enabled = !!status?.isEnabled;
    const enrolledOn = status?.enrolledAt ? new Date(status.enrolledAt).toLocaleDateString() : '';

    return (
        <section className="as-card" data-testid="authenticator-setup-card" aria-label="Authenticator App">
            <div className="as-header">
                <div className="as-title"><Smartphone size={15} /><span>Authenticator App (2FA)</span></div>
                {status && (
                    <span className={`as-badge ${enabled ? 'is-on' : 'is-off'}`} data-testid="authenticator-status-badge">
                        {enabled ? 'Enabled' : 'Not Configured'}
                    </span>
                )}
            </div>

            {loadFailed && !status && (
                <p className="as-muted">Unable to load authenticator status right now.</p>
            )}

            {notice && mode === 'idle' && (
                <div className="as-notice" role="status"><Check size={14} /><span>{notice}</span></div>
            )}

            {error && (
                <div className="as-error" role="alert"><AlertCircle size={14} /><span>{error}</span></div>
            )}

            {mode === 'idle' && status && (
                <>
                    <p className="as-muted">
                        {enabled
                            ? `Sign in with a rotating code from your authenticator app${enrolledOn ? ` (enabled ${enrolledOn})` : ''}. Email codes remain available as a backup.`
                            : 'Use Google Authenticator, Microsoft Authenticator, Authy or 1Password to sign in without waiting for an email.'}
                    </p>
                    <div className="as-actions">
                        {enabled ? (
                            <button type="button" className="as-btn as-btn-outline" onClick={() => { setNotice(''); setMode('disable'); }}>
                                <ShieldOff size={14} /> Disable
                            </button>
                        ) : (
                            <button type="button" className="as-btn as-btn-primary" onClick={() => { setNotice(''); setMode('password'); }}>
                                <ShieldCheck size={14} /> Set Up Authenticator App
                            </button>
                        )}
                    </div>
                </>
            )}

            {mode === 'password' && (
                <form className="as-form" onSubmit={handleBeginSetup} noValidate>
                    <label htmlFor="as-setup-password" className="as-label">Current Password</label>
                    <input
                        id="as-setup-password"
                        type="password"
                        className="as-input"
                        autoComplete="current-password"
                        placeholder="Confirm your password to continue"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        disabled={busy}
                        autoFocus
                    />
                    <div className="as-actions">
                        <button type="button" className="as-btn as-btn-outline" onClick={reset} disabled={busy}>Cancel</button>
                        <button type="submit" className="as-btn as-btn-primary" disabled={busy}>
                            {busy ? <Loader2 size={14} className="spin" /> : 'Continue'}
                        </button>
                    </div>
                </form>
            )}

            {mode === 'pair' && setup && (
                <form className="as-form" onSubmit={handleConfirm} noValidate>
                    <p className="as-step">1. Scan this QR code with your authenticator app.</p>
                    <div className="as-qr-wrap">
                        <img className="as-qr" src={qrDataUrl} alt="Authenticator app QR code" width={192} height={192} />
                    </div>

                    <details className="as-manual" open>
                        <summary>Can&apos;t scan? Enter setup key manually</summary>
                        <dl className="as-manual-grid">
                            <dt>Account</dt><dd>{setup.accountName}</dd>
                            <dt>Issuer</dt><dd>{setup.issuer}</dd>
                            <dt>Type</dt><dd>Time-based ({setup.periodSeconds}s, {setup.digits} digits)</dd>
                            <dt>Key</dt>
                            <dd className="as-key-row">
                                <code className="as-key" data-testid="authenticator-manual-key">{formatSetupKey(setup.manualEntryKey)}</code>
                                <button type="button" className="as-btn as-btn-outline as-btn-sm" onClick={() => void handleCopy()}>
                                    {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? 'Copied' : 'Copy Key'}
                                </button>
                            </dd>
                        </dl>
                    </details>

                    <p className="as-step">2. Enter the {CODE_LENGTH}-digit code shown in the app.</p>
                    <label htmlFor="as-confirm-code" className="as-label">Verification Code</label>
                    <input
                        id="as-confirm-code"
                        type="text"
                        className="as-input as-code-input"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={CODE_LENGTH}
                        placeholder={'0'.repeat(CODE_LENGTH)}
                        value={code}
                        onChange={(e) => setCode(digitsOnly(e.target.value))}
                        disabled={busy}
                    />
                    <div className="as-actions">
                        <button type="button" className="as-btn as-btn-outline" onClick={reset} disabled={busy}>Cancel</button>
                        <button type="submit" className="as-btn as-btn-primary" disabled={busy || code.length !== CODE_LENGTH}>
                            {busy ? <Loader2 size={14} className="spin" /> : 'Verify & Activate'}
                        </button>
                    </div>
                </form>
            )}

            {mode === 'disable' && (
                <form className="as-form" onSubmit={handleDisable} noValidate>
                    <label htmlFor="as-disable-password" className="as-label">Current Password</label>
                    <input
                        id="as-disable-password"
                        type="password"
                        className="as-input"
                        autoComplete="current-password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        disabled={busy}
                        autoFocus
                    />
                    <label htmlFor="as-disable-code" className="as-label">Authenticator Code</label>
                    <input
                        id="as-disable-code"
                        type="text"
                        className="as-input as-code-input"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={CODE_LENGTH}
                        placeholder={'0'.repeat(CODE_LENGTH)}
                        value={code}
                        onChange={(e) => setCode(digitsOnly(e.target.value))}
                        disabled={busy}
                    />
                    <div className="as-actions">
                        <button type="button" className="as-btn as-btn-outline" onClick={reset} disabled={busy}>Cancel</button>
                        <button type="submit" className="as-btn as-btn-danger" disabled={busy}>
                            {busy ? <Loader2 size={14} className="spin" /> : 'Disable Authenticator App'}
                        </button>
                    </div>
                </form>
            )}
        </section>
    );
}
