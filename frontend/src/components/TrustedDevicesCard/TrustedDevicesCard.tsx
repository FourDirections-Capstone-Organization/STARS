import { useCallback, useEffect, useState } from 'react';
import { Laptop, Monitor, Smartphone, Tablet, ShieldCheck, Loader2, Trash2 } from 'lucide-react';
import api from '../../api';
import { authCookieConfig } from '../../utils/authCookieConfig';
import { useToast } from '../Toast/Toast';
import ConfirmationModal from '../ConfirmationModal/ConfirmationModal';
import './TrustedDevicesCard.css';

export interface TrustedDeviceItem {
    id: string;
    deviceName: string;
    deviceType: string;
    browser: string;
    operatingSystem: string;
    ipAddress?: string | null;
    location: string;
    createdAt: string;
    lastUsedAt: string;
    expiresAt: string;
    isCurrentDevice: boolean;
}

interface TrustedDevicesList {
    devices: TrustedDeviceItem[];
    maxTrustedDevices: number;
    trustDurationDays: number;
}

type Pending = { kind: 'one'; device: TrustedDeviceItem } | { kind: 'all' } | null;

function errorMessage(err: any, fallback: string): string {
    const body = err?.response?.data;
    return body?.message ?? body?.Message ?? fallback;
}

function formatDate(value: string): string {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function DeviceIcon({ type }: { type: string }) {
    const t = (type || '').toLowerCase();
    if (t.includes('mobile') || t.includes('phone')) return <Smartphone size={18} />;
    if (t.includes('tablet')) return <Tablet size={18} />;
    if (t.includes('laptop')) return <Laptop size={18} />;
    return <Monitor size={18} />;
}

/**
 * Self-service "Trusted devices" (MFA remember-this-device) management, shared by every
 * dashboard's Profile → Security section. Requests go through the same-origin proxy so the
 * HttpOnly device cookie is sent and the server can flag the current browser.
 */
export default function TrustedDevicesCard() {
    const toast = useToast();
    const [data, setData] = useState<TrustedDevicesList | null>(null);
    const [loadFailed, setLoadFailed] = useState(false);
    const [pending, setPending] = useState<Pending>(null);
    const [busy, setBusy] = useState(false);

    const load = useCallback(async () => {
        try {
            const res = await api.get<any>('/api/Auth/trusted-devices', undefined, authCookieConfig);
            const d = res.data?.data ?? res.data;
            setData({
                devices: Array.isArray(d?.devices) ? d.devices : [],
                maxTrustedDevices: d?.maxTrustedDevices ?? 0,
                trustDurationDays: d?.trustDurationDays ?? 30,
            });
            setLoadFailed(false);
        } catch {
            setLoadFailed(true);
        }
    }, []);

    useEffect(() => { void load(); }, [load]);

    const handleConfirm = async () => {
        if (!pending || busy) return;
        setBusy(true);
        try {
            if (pending.kind === 'one') {
                await api.delete(`/api/Auth/trusted-devices/${encodeURIComponent(pending.device.id)}`, authCookieConfig);
                toast.success('Trusted device removed.');
            } else {
                await api.post('/api/Auth/trusted-devices/revoke-all', undefined, authCookieConfig);
                toast.success('All trusted devices were revoked.');
            }
            setPending(null);
            await load();
        } catch (err: any) {
            toast.error(errorMessage(err, 'Unable to update trusted devices. Please try again.'));
            setPending(null);
        } finally {
            setBusy(false);
        }
    };

    const devices = data?.devices ?? [];

    return (
        <section className="td-card" data-testid="trusted-devices-card" aria-label="Trusted Devices">
            <div className="td-header">
                <div className="td-title"><ShieldCheck size={15} /><span>Trusted Devices</span></div>
                {data && data.maxTrustedDevices > 0 && (
                    <span className="td-badge" data-testid="trusted-devices-count">
                        {devices.length} / {data.maxTrustedDevices} trusted devices
                    </span>
                )}
            </div>

            {loadFailed && !data && (
                <p className="td-muted" data-testid="trusted-devices-error">Unable to load trusted devices right now.</p>
            )}

            {data && devices.length === 0 && (
                <p className="td-muted" data-testid="trusted-devices-empty">
                    No trusted devices. Check &quot;Trust this device for {data.trustDurationDays} days&quot; when you verify your sign-in to skip verification codes on that browser.
                </p>
            )}

            {devices.length > 0 && (
                <>
                    <p className="td-muted">
                        These browsers skip verification codes after you enter your password. Remove any you no longer use.
                    </p>
                    {!devices.some((d) => d.isCurrentDevice) && (
                        <p className="td-muted" data-testid="trusted-devices-origin-note">
                            Browsers trusted on the Speedex Portal (speedex-system.vercel.app) are listed and can be removed here. The &quot;This device&quot; label only appears on the site where you signed in.
                        </p>
                    )}
                    <ul className="td-list">
                        {devices.map((d) => (
                            <li key={d.id} className="td-item" data-testid="trusted-device-item">
                                <span className="td-icon"><DeviceIcon type={d.deviceType} /></span>
                                <div className="td-info">
                                    <div className="td-name">
                                        <strong>{d.deviceName}</strong>
                                        {d.isCurrentDevice && <span className="td-pill" data-testid="trusted-device-current">This device</span>}
                                    </div>
                                    <span className="td-meta">{d.location}</span>
                                    <span className="td-meta">Last used {formatDate(d.lastUsedAt)} · Expires {formatDate(d.expiresAt)}</span>
                                </div>
                                <button
                                    type="button"
                                    className="td-btn td-btn-outline td-btn-sm"
                                    onClick={() => setPending({ kind: 'one', device: d })}
                                    disabled={busy}
                                    aria-label={`Remove ${d.deviceName}`}
                                >
                                    <Trash2 size={13} /> Remove
                                </button>
                            </li>
                        ))}
                    </ul>
                    <div className="td-actions">
                        <button type="button" className="td-btn td-btn-danger" onClick={() => setPending({ kind: 'all' })} disabled={busy}>
                            {busy ? <Loader2 size={14} className="spin" /> : 'Revoke All Trusted Devices'}
                        </button>
                    </div>
                </>
            )}

            <ConfirmationModal
                isOpen={pending !== null}
                variant="danger"
                title={pending?.kind === 'all' ? 'Revoke all trusted devices?' : 'Remove trusted device?'}
                description={pending?.kind === 'all'
                    ? 'Every browser will need a verification code the next time you sign in, including this one.'
                    : `${pending?.kind === 'one' ? pending.device.deviceName : 'This device'} will need a verification code the next time you sign in.`}
                confirmLabel={pending?.kind === 'all' ? 'Revoke All' : 'Remove'}
                isLoading={busy}
                onConfirm={() => void handleConfirm()}
                onCancel={() => { if (!busy) setPending(null); }}
            />
        </section>
    );
}
