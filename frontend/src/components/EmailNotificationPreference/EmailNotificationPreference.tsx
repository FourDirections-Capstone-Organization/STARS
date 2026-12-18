import React, { useEffect, useState } from 'react';
import { Bell, Mail, Check, X } from 'lucide-react';
import api from '../../api';
import { useToast } from '../Toast/Toast';
import { getTabAuthItem, setTabAuthItem } from '../Auth/authRedirect';

const PREF_EVENT = 'stars:email-notif-pref-updated';

interface PrefDetail {
    enabled: boolean;
    prompted: boolean;
}

function broadcastPref(enabled: boolean, prompted: boolean) {
    setTabAuthItem('emailNotificationsEnabled', String(enabled));
    setTabAuthItem('emailNotificationsPrompted', String(prompted));
    window.dispatchEvent(new CustomEvent<PrefDetail>(PREF_EVENT, { detail: { enabled, prompted } }));
}

export const EmailNotificationOptInModal: React.FC = () => {
    const [open, setOpen] = useState(false);
    const [saving, setSaving] = useState(false);
    const { success, error } = useToast();

    useEffect(() => {
        if (getTabAuthItem('emailNotificationsPrompted') === 'true') {
            return;
        }
        let active = true;
        api.get('/api/Auth/me')
            .then(res => {
                const data = res?.data?.isSuccess ? res.data.data : null;
                if (!active || !data) return;
                const enabled = Boolean(data.emailNotificationsEnabled);
                const prompted = Boolean(data.emailNotificationsPrompted);
                broadcastPref(enabled, prompted);
                if (!prompted) {
                    setOpen(true);
                }
            })
            .catch(() => { });
        return () => { active = false; };
    }, []);

    useEffect(() => {
        const handler = (e: Event) => {
            const detail = (e as CustomEvent<PrefDetail>).detail;
            if (detail?.prompted) setOpen(false);
        };
        window.addEventListener(PREF_EVENT, handler);
        return () => window.removeEventListener(PREF_EVENT, handler);
    }, []);

    if (!open) return null;

    const handleChoice = async (enabled: boolean) => {
        setSaving(true);
        try {
            await api.patch('/api/Profile/email-notifications', { emailNotificationsEnabled: enabled });
            broadcastPref(enabled, true);
            setOpen(false);
            success(enabled ? 'Email notifications enabled.' : 'Email notifications kept off. You can enable them anytime in Profile/Settings.');
        } catch (err: any) {
            error(err?.response?.data?.message || 'Failed to save email notification preference.');
        } finally {
            setSaving(false);
        }
    };

    return (
        <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="email-optin-title"
            style={{
                position: 'fixed',
                inset: 0,
                background: 'rgba(15, 23, 42, 0.5)',
                backdropFilter: 'blur(3px)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                zIndex: 9999,
                padding: 16,
            }}
        >
            <div
                style={{
                    background: 'var(--bg-surface, #ffffff)',
                    color: 'var(--text-primary, #0f172a)',
                    borderRadius: 14,
                    maxWidth: 440,
                    width: '100%',
                    padding: 24,
                    boxShadow: '0 20px 50px rgba(15, 23, 42, 0.25)',
                    border: '1px solid var(--border, #e2e8f0)',
                }}
            >
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 }}>
                    <div
                        style={{
                            width: 40,
                            height: 40,
                            borderRadius: 10,
                            background: 'rgba(59, 130, 246, 0.12)',
                            color: '#2563eb',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            flexShrink: 0,
                        }}
                    >
                        <Mail size={20} />
                    </div>
                    <div>
                        <h3 id="email-optin-title" style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>
                            Receive Email Notifications?
                        </h3>
                        <p style={{ margin: '2px 0 0', fontSize: 12.5, color: 'var(--text-secondary, #64748b)' }}>
                            Off by default — your choice
                        </p>
                    </div>
                </div>
                <p style={{ margin: '0 0 20px', fontSize: 13.5, lineHeight: 1.55, color: 'var(--text-secondary, #475569)' }}>
                    Would you like to receive email notifications for task assignments, status updates, and deadline alerts?
                    In-app notifications will always remain active, and you can change this setting anytime in your Profile or Settings tab.
                </p>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, flexWrap: 'wrap' }}>
                    <button
                        type="button"
                        disabled={saving}
                        onClick={() => handleChoice(false)}
                        style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 6,
                            padding: '8px 14px',
                            borderRadius: 8,
                            border: '1px solid var(--border, #cbd5e1)',
                            background: 'transparent',
                            color: 'var(--text-primary, #334155)',
                            fontSize: 13,
                            fontWeight: 600,
                            cursor: saving ? 'not-allowed' : 'pointer',
                        }}
                    >
                        <X size={14} /> No, Keep Off
                    </button>
                    <button
                        type="button"
                        disabled={saving}
                        onClick={() => handleChoice(true)}
                        style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 6,
                            padding: '8px 16px',
                            borderRadius: 8,
                            border: 'none',
                            background: '#2563eb',
                            color: '#ffffff',
                            fontSize: 13,
                            fontWeight: 600,
                            cursor: saving ? 'not-allowed' : 'pointer',
                        }}
                    >
                        <Check size={14} /> Yes, Enable
                    </button>
                </div>
            </div>
        </div>
    );
};

export const EmailNotificationPreferenceCard: React.FC = () => {
    const [enabled, setEnabled] = useState<boolean>(() => getTabAuthItem('emailNotificationsEnabled') === 'true');
    const [loading, setLoading] = useState<boolean>(() => getTabAuthItem('emailNotificationsPrompted') === null);
    const [saving, setSaving] = useState(false);
    const { success, error } = useToast();

    useEffect(() => {
        let active = true;
        api.get('/api/Auth/me')
            .then(res => {
                const data = res?.data?.isSuccess ? res.data.data : null;
                if (!active || !data) return;
                const val = Boolean(data.emailNotificationsEnabled);
                const prompted = Boolean(data.emailNotificationsPrompted);
                setEnabled(val);
                broadcastPref(val, prompted);
            })
            .catch(() => { })
            .finally(() => {
                if (active) setLoading(false);
            });
        return () => { active = false; };
    }, []);

    useEffect(() => {
        const handler = (e: Event) => {
            const detail = (e as CustomEvent<PrefDetail>).detail;
            if (typeof detail?.enabled === 'boolean') {
                setEnabled(detail.enabled);
            }
        };
        window.addEventListener(PREF_EVENT, handler);
        return () => window.removeEventListener(PREF_EVENT, handler);
    }, []);

    const handleToggle = async () => {
        if (saving || loading) return;
        const next = !enabled;
        setEnabled(next);
        setSaving(true);
        try {
            await api.patch('/api/Profile/email-notifications', { emailNotificationsEnabled: next });
            broadcastPref(next, true);
            success(next ? 'Email notifications enabled.' : 'Email notifications turned off.');
        } catch (err: any) {
            setEnabled(!next);
            error(err?.response?.data?.message || 'Failed to update email notification preference.');
        } finally {
            setSaving(false);
        }
    };

    return (
        <div
            style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 16,
                padding: '16px 20px',
                borderRadius: 12,
                border: '1px solid var(--border, #e2e8f0)',
                background: 'var(--bg-surface, #ffffff)',
                marginTop: 16,
            }}
        >
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
                <div
                    style={{
                        width: 36,
                        height: 36,
                        borderRadius: 9,
                        background: enabled ? 'rgba(37, 99, 235, 0.12)' : 'rgba(100, 116, 139, 0.1)',
                        color: enabled ? '#2563eb' : '#64748b',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                    }}
                >
                    <Bell size={18} />
                </div>
                <div>
                    <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary, #0f172a)' }}>
                        Email Notifications
                    </div>
                    <div style={{ fontSize: 12.5, color: 'var(--text-secondary, #64748b)', marginTop: 2 }}>
                        Receive email alerts for task assignments, updates, and deadlines (off by default).
                    </div>
                </div>
            </div>
            <button
                type="button"
                role="switch"
                aria-checked={enabled}
                aria-label="Email Notifications"
                disabled={saving || loading}
                onClick={handleToggle}
                style={{
                    position: 'relative',
                    width: 44,
                    height: 24,
                    borderRadius: 999,
                    border: 'none',
                    background: enabled ? '#2563eb' : '#cbd5e1',
                    cursor: saving || loading ? 'not-allowed' : 'pointer',
                    transition: 'background 0.2s ease',
                    flexShrink: 0,
                    padding: 0,
                    opacity: saving || loading ? 0.7 : 1,
                }}
            >
                <span
                    style={{
                        position: 'absolute',
                        top: 3,
                        left: enabled ? 23 : 3,
                        width: 18,
                        height: 18,
                        borderRadius: '50%',
                        background: '#ffffff',
                        boxShadow: '0 1px 3px rgba(0,0,0,0.2)',
                        transition: 'left 0.2s ease',
                    }}
                />
            </button>
        </div>
    );
};
