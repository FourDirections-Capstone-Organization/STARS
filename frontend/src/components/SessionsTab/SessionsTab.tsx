import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import {
    Check,
    Clock,
    LogOut,
    MapPin,
    Monitor,
    RefreshCw,
    ShieldAlert,
    ShieldCheck,
    Smartphone,
    Tablet,
    X,
} from 'lucide-react';
import StatusCard from '../StatusCard/StatusCard';
import DataTable, { DataTableColumn, DataTableTab } from '../ui/DataTable';
import StatusBadge from '../ui/StatusBadge';
import ErrorBanner from '../ui/ErrorBanner';
import ConfirmationModal from '../ConfirmationModal/ConfirmationModal';
import { useToast } from '../Toast/Toast';
import './SessionsTab.css';

export interface SessionItem {
    id: string;
    deviceName: string;
    deviceType: string;
    browser: string;
    operatingSystem: string;
    ipAddress?: string | null;
    location: string;
    status: 'Logged In' | 'Logged Out' | string;
    isCurrent: boolean;
    createdAt: string;
    lastActivityAt: string;
    revokedAt?: string | null;
    revokedReason?: string | null;
}

export interface PendingLoginApprovalItem {
    requestId: string;
    deviceName: string;
    deviceType: string;
    browser: string;
    operatingSystem: string;
    ipAddress?: string | null;
    location: string;
    createdAt: string;
    expiresAt: string;
}

type SessionFilterTab = 'all' | 'logged-in' | 'logged-out';

const SESSIONS_SYNC_INTERVAL_MS = 3000;

function DeviceIcon({ deviceType }: { deviceType?: string }) {
    const normalized = (deviceType || '').toLowerCase();
    if (normalized === 'mobile') return <Smartphone size={18} />;
    if (normalized === 'tablet') return <Tablet size={18} />;
    return <Monitor size={18} />;
}

function formatDateTime(iso?: string | null): string {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
    });
}

function formatRevokedReason(reason?: string | null): string {
    if (!reason) return 'Signed Out';
    switch (reason) {
        case 'UserRevoked':
        case 'UserRevokedOthers':
            return 'Revoked';
        case 'UserLogout':
            return 'Signed Out';
        case 'InactivityTimeout':
            return 'Expired';
        case 'PasswordChanged':
            return 'Password Changed';
        case 'AccountDeactivated':
            return 'Account Deactivated';
        default:
            return reason;
    }
}

export default function SessionsTab() {
    const { success, info, error: toastError } = useToast();

    const [sessions, setSessions] = useState<SessionItem[]>([]);
    const [pendingApprovals, setPendingApprovals] = useState<PendingLoginApprovalItem[]>([]);
    const [loading, setLoading] = useState<boolean>(true);
    const [refreshing, setRefreshing] = useState<boolean>(false);
    const [error, setError] = useState<string>('');

    const [activeFilter, setActiveFilter] = useState<SessionFilterTab>('all');
    const [searchQuery, setSearchQuery] = useState<string>('');

    const [revokeTarget, setRevokeTarget] = useState<SessionItem | null>(null);
    const [revokeAllOpen, setRevokeAllOpen] = useState<boolean>(false);
    const [actionLoading, setActionLoading] = useState<boolean>(false);
    const [approvalBusyId, setApprovalBusyId] = useState<string | null>(null);
    const [nowMs, setNowMs] = useState<number>(() => Date.now());

    const versionRef = useRef<number | null>(null);

    const fetchPendingApprovals = useCallback(async () => {
        try {
            const res = await axios.get<any>('/api/Auth/pending-login-approvals', {
                headers: { 'X-Heartbeat': 'true' } as any,
            });
            const payload = res?.data?.data ?? res?.data;
            if (Array.isArray(payload)) {
                setPendingApprovals(payload);
                setNowMs(Date.now());
            }
        } catch {
            // Best-effort secondary fetch
        }
    }, []);

    const fetchSessions = useCallback(async (opts?: { sinceVersion?: number | null; silent?: boolean }) => {
        const useSince = opts?.sinceVersion !== undefined ? opts.sinceVersion : null;
        if (!opts?.silent) {
            setError('');
        }

        try {
            const url =
                useSince !== null
                    ? `/api/Auth/sessions?sinceVersion=${useSince}`
                    : '/api/Auth/sessions';

            const res = await axios.get<any>(url, {
                headers: opts?.silent ? ({ 'X-Heartbeat': 'true' } as any) : undefined,
            });

            const payload = res?.data?.data ?? res?.data;
            if (!payload) return;

            if (typeof payload.version === 'number') {
                versionRef.current = payload.version;
            }

            if (payload.unchanged === true) {
                return;
            }

            if (Array.isArray(payload.sessions)) {
                setSessions(payload.sessions);
            }
        } catch (err: any) {
            if (!opts?.silent) {
                const msg =
                    err?.response?.data?.message ||
                    err?.message ||
                    'Failed to load active sessions.';
                setError(msg);
            }
        } finally {
            setLoading(false);
            setRefreshing(false);
        }
    }, []);

    const loadAll = useCallback(
        async (isManualRefresh = false) => {
            if (isManualRefresh) setRefreshing(true);
            await Promise.all([
                fetchSessions({ sinceVersion: null, silent: false }),
                fetchPendingApprovals(),
            ]);
        },
        [fetchSessions, fetchPendingApprovals]
    );

    useEffect(() => {
        void loadAll(false);
    }, [loadAll]);

    // Visibility-aware 3-second instant sync using sinceVersion (0 DB queries when unchanged)
    useEffect(() => {
        const sync = () => {
            if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
            void fetchSessions({ sinceVersion: versionRef.current, silent: true });
            void fetchPendingApprovals();
        };

        const interval = setInterval(sync, SESSIONS_SYNC_INTERVAL_MS);

        const handleVisibility = () => {
            if (document.visibilityState === 'visible') {
                sync();
            }
        };

        const handleApprovalResponded = () => {
            void fetchSessions({ sinceVersion: null, silent: true });
            void fetchPendingApprovals();
        };

        document.addEventListener('visibilitychange', handleVisibility);
        window.addEventListener('stars:session-approval-responded', handleApprovalResponded);

        return () => {
            clearInterval(interval);
            document.removeEventListener('visibilitychange', handleVisibility);
            window.removeEventListener('stars:session-approval-responded', handleApprovalResponded);
        };
    }, [fetchSessions, fetchPendingApprovals]);

    // Live countdown ticker for inline pending approvals
    useEffect(() => {
        if (pendingApprovals.length === 0) return;
        const timer = setInterval(() => {
            const currentNow = Date.now();
            setNowMs(currentNow);
            setPendingApprovals((prev) =>
                prev.filter((item) => new Date(item.expiresAt).getTime() > currentNow)
            );
        }, 1000);
        return () => clearInterval(timer);
    }, [pendingApprovals.length]);

    const loggedInSessions = useMemo(
        () => sessions.filter((s) => s.status === 'Logged In'),
        [sessions]
    );
    const loggedOutSessions = useMemo(
        () => sessions.filter((s) => s.status !== 'Logged In'),
        [sessions]
    );
    const otherLoggedInCount = useMemo(
        () => loggedInSessions.filter((s) => !s.isCurrent).length,
        [loggedInSessions]
    );

    const filteredSessions = useMemo(() => {
        const byTab =
            activeFilter === 'logged-in'
                ? loggedInSessions
                : activeFilter === 'logged-out'
                    ? loggedOutSessions
                    : sessions;

        const q = searchQuery.trim().toLowerCase();
        if (!q) return byTab;

        return byTab.filter((s) =>
            [s.deviceName, s.browser, s.operatingSystem, s.location, s.ipAddress || '', s.status]
                .join(' ')
                .toLowerCase()
                .includes(q)
        );
    }, [sessions, loggedInSessions, loggedOutSessions, activeFilter, searchQuery]);

    const handleRevokeSession = async () => {
        if (!revokeTarget || actionLoading) return;
        const target = revokeTarget;
        setActionLoading(true);
        try {
            await axios.delete(`/api/Auth/sessions/${target.id}`);
            const nowIso = new Date().toISOString();
            setSessions((prev) =>
                prev.map((s) =>
                    s.id === target.id
                        ? { ...s, status: 'Logged Out', revokedAt: nowIso, revokedReason: 'UserRevoked' }
                        : s
                )
            );
            setRevokeTarget(null);
            success(`Revoked session on ${target.deviceName}.`);
            void fetchSessions({ sinceVersion: null, silent: true });
        } catch (err: any) {
            toastError(
                err?.response?.data?.message || 'Failed to revoke session. Please try again.'
            );
        } finally {
            setActionLoading(false);
        }
    };

    const handleRevokeOtherSessions = async () => {
        if (actionLoading) return;
        setActionLoading(true);
        try {
            await axios.post('/api/Auth/sessions/revoke-others');
            const nowIso = new Date().toISOString();
            setSessions((prev) =>
                prev.map((s) =>
                    s.status === 'Logged In' && !s.isCurrent
                        ? { ...s, status: 'Logged Out', revokedAt: nowIso, revokedReason: 'UserRevokedOthers' }
                        : s
                )
            );
            setRevokeAllOpen(false);
            success('All other active sessions have been revoked.');
            void fetchSessions({ sinceVersion: null, silent: true });
        } catch (err: any) {
            toastError(
                err?.response?.data?.message || 'Failed to revoke other sessions. Please try again.'
            );
        } finally {
            setActionLoading(false);
        }
    };

    const handleRespondApproval = async (requestId: string, approve: boolean) => {
        if (approvalBusyId) return;
        setApprovalBusyId(requestId);
        try {
            await axios.post(
                `/api/Auth/login-approval/${requestId}/${approve ? 'approve' : 'deny'}`,
                {}
            );
            setPendingApprovals((prev) => prev.filter((item) => item.requestId !== requestId));
            window.dispatchEvent(
                new CustomEvent('stars:session-approval-responded', {
                    detail: { requestId, approved: approve },
                })
            );
            if (approve) {
                success('Login request approved.');
            } else {
                info('Login request denied.');
            }
            void fetchSessions({ sinceVersion: null, silent: true });
        } catch {
            toastError('Unable to process login approval request. Please try again.');
        } finally {
            setApprovalBusyId(null);
        }
    };

    const filterTabs: DataTableTab[] = [
        { key: 'all', label: 'All', badge: sessions.length },
        { key: 'logged-in', label: 'Logged In', badge: loggedInSessions.length },
        { key: 'logged-out', label: 'Logged Out', badge: loggedOutSessions.length },
    ];

    const columns: DataTableColumn<SessionItem>[] = [
        {
            header: 'Device',
            accessor: (row) => (
                <div className="sessions-device-cell">
                    <div className={`sessions-device-icon ${row.isCurrent ? 'is-current' : ''}`}>
                        <DeviceIcon deviceType={row.deviceType} />
                    </div>
                    <div className="sessions-device-meta">
                        <div className="sessions-device-title-row">
                            <span className="sessions-device-name">{row.deviceName}</span>
                            {row.isCurrent && (
                                <span className="sessions-current-pill">Current Device</span>
                            )}
                        </div>
                        <span className="sessions-device-sub">
                            {row.browser} · {row.operatingSystem}
                        </span>
                    </div>
                </div>
            ),
        },
        {
            header: 'Location & IP',
            accessor: (row) => (
                <div className="sessions-location-cell">
                    <span className="sessions-location-line">
                        <MapPin size={14} className="sessions-location-pin" />
                        <span>{row.location || 'Approximate location unavailable'}</span>
                    </span>
                    {row.ipAddress && (
                        <span className="sessions-ip-mono">{row.ipAddress}</span>
                    )}
                </div>
            ),
        },
        {
            header: 'Status',
            accessor: (row) => (
                <div className="sessions-status-cell">
                    <StatusBadge status={row.status} />
                    {row.status !== 'Logged In' && (
                        <span className="sessions-status-reason">
                            {formatRevokedReason(row.revokedReason)}
                        </span>
                    )}
                </div>
            ),
        },
        {
            header: 'Activity',
            accessor: (row) => (
                <div className="sessions-time-cell">
                    <span className="sessions-time-primary">
                        {row.status === 'Logged In'
                            ? `Active ${formatDateTime(row.lastActivityAt)}`
                            : `Ended ${formatDateTime(row.revokedAt || row.lastActivityAt)}`}
                    </span>
                    <span className="sessions-time-sub">
                        Signed in {formatDateTime(row.createdAt)}
                    </span>
                </div>
            ),
        },
        {
            header: 'Action',
            className: 'sessions-action-col',
            accessor: (row) => {
                if (row.status !== 'Logged In') {
                    return <span className="sessions-muted-dash">—</span>;
                }
                if (row.isCurrent) {
                    return <span className="sessions-current-label">Current Session</span>;
                }
                return (
                    <button
                        type="button"
                        className="sessions-revoke-btn"
                        onClick={(e) => {
                            e.stopPropagation();
                            setRevokeTarget(row);
                        }}
                    >
                        <LogOut size={14} />
                        Revoke
                    </button>
                );
            },
        },
    ];

    return (
        <div className="sessions-tab-page" data-testid="sessions-tab">
            {/* KPI Summary Row */}
            <div className="sessions-kpi-grid">
                <StatusCard
                    label="Logged In Sessions"
                    value={loggedInSessions.length}
                    variant="teal"
                    icon={<ShieldCheck size={18} />}
                    subtext="Active authenticated devices"
                    loading={loading}
                    testId="kpi-logged-in-sessions"
                />
                <StatusCard
                    label="Logged Out Sessions"
                    value={loggedOutSessions.length}
                    variant="info"
                    icon={<Clock size={18} />}
                    subtext="Recent signed-out or revoked history"
                    loading={loading}
                    testId="kpi-logged-out-sessions"
                />
                <StatusCard
                    label="Pending Approvals"
                    value={pendingApprovals.length}
                    variant={pendingApprovals.length > 0 ? 'warning' : 'info'}
                    icon={<ShieldAlert size={18} />}
                    subtext={
                        pendingApprovals.length > 0
                            ? 'New device awaiting confirmation'
                            : 'No pending login requests'
                    }
                    loading={loading}
                    testId="kpi-pending-approvals"
                />
            </div>

            {error && <ErrorBanner message={error} />}

            {/* Pending Login Requests Section */}
            {pendingApprovals.length > 0 && (
                <section className="sessions-pending-section" aria-label="Pending Login Requests">
                    <div className="sessions-pending-header">
                        <div className="sessions-pending-title-wrap">
                            <ShieldAlert size={18} className="sessions-pending-icon" />
                            <div>
                                <h3 className="sessions-pending-title">Pending Login Requests</h3>
                                <p className="sessions-pending-subtitle">
                                    Review and confirm new device sign-in attempts for your account.
                                </p>
                            </div>
                        </div>
                    </div>

                    <div className="sessions-pending-grid">
                        {pendingApprovals.map((req) => {
                            const secondsLeft = Math.max(
                                0,
                                Math.ceil((new Date(req.expiresAt).getTime() - nowMs) / 1000)
                            );
                            const busy = approvalBusyId === req.requestId;

                            return (
                                <div
                                    key={req.requestId}
                                    className="sessions-pending-card"
                                    data-testid={`pending-approval-card-${req.requestId}`}
                                >
                                    <div className="sessions-pending-card-top">
                                        <div className="sessions-device-cell">
                                            <div className="sessions-device-icon is-pending">
                                                <DeviceIcon deviceType={req.deviceType} />
                                            </div>
                                            <div className="sessions-device-meta">
                                                <span className="sessions-device-name">{req.deviceName}</span>
                                                <span className="sessions-device-sub">
                                                    {req.browser} · {req.operatingSystem}
                                                </span>
                                            </div>
                                        </div>
                                        <span className="sessions-pending-ttl">
                                            <Clock size={12} />
                                            {secondsLeft}s left
                                        </span>
                                    </div>

                                    <div className="sessions-pending-details">
                                        <span className="sessions-location-line">
                                            <MapPin size={14} className="sessions-location-pin" />
                                            {req.location}
                                        </span>
                                        {req.ipAddress && (
                                            <span className="sessions-ip-mono">{req.ipAddress}</span>
                                        )}
                                    </div>

                                    <div className="sessions-pending-actions">
                                        <button
                                            type="button"
                                            className="sessions-btn-deny"
                                            disabled={busy}
                                            onClick={() => void handleRespondApproval(req.requestId, false)}
                                        >
                                            <X size={14} />
                                            Deny
                                        </button>
                                        <button
                                            type="button"
                                            className="sessions-btn-approve"
                                            disabled={busy}
                                            onClick={() => void handleRespondApproval(req.requestId, true)}
                                        >
                                            <Check size={14} />
                                            Approve Login
                                        </button>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </section>
            )}

            {/* Sessions DataTable */}
            <DataTable<SessionItem>
                title="Active & Recent Sessions"
                columns={columns}
                data={filteredSessions}
                loading={loading}
                tabs={filterTabs}
                activeTab={activeFilter}
                onTabChange={(key) => setActiveFilter(key as SessionFilterTab)}
                searchQuery={searchQuery}
                onSearchChange={setSearchQuery}
                searchPlaceholder="Search device, location, or IP…"
                emptyMessage={
                    activeFilter === 'logged-in'
                        ? 'No active sessions found.'
                        : activeFilter === 'logged-out'
                            ? 'No logged-out sessions recorded yet.'
                            : 'No sessions found.'
                }
                emptyIcon={<Monitor size={28} />}
                headerRight={
                    <div className="sessions-toolbar-actions">
                        <button
                            type="button"
                            className="sessions-refresh-btn"
                            onClick={() => void loadAll(true)}
                            disabled={refreshing}
                            aria-label="Refresh sessions"
                        >
                            <RefreshCw size={14} className={refreshing ? 'sessions-spin' : ''} />
                            Refresh
                        </button>
                        {otherLoggedInCount > 0 && (
                            <button
                                type="button"
                                className="sessions-revoke-all-btn"
                                onClick={() => setRevokeAllOpen(true)}
                            >
                                <LogOut size={14} />
                                Revoke All Other Sessions
                            </button>
                        )}
                    </div>
                }
            />

            {/* Single Session Revoke Confirmation */}
            <ConfirmationModal
                isOpen={Boolean(revokeTarget)}
                variant="danger"
                title="Revoke Session"
                description={
                    revokeTarget
                        ? `Are you sure you want to log out "${revokeTarget.deviceName}" (${revokeTarget.location})?`
                        : ''
                }
                notice="This device will be signed out immediately on its next request."
                confirmLabel="Revoke Session"
                isLoading={actionLoading}
                onConfirm={() => void handleRevokeSession()}
                onCancel={() => {
                    if (!actionLoading) setRevokeTarget(null);
                }}
            />

            {/* Revoke All Other Sessions Confirmation */}
            <ConfirmationModal
                isOpen={revokeAllOpen}
                variant="danger"
                title="Revoke All Other Sessions"
                description={`Are you sure you want to log out ${otherLoggedInCount} other active ${otherLoggedInCount === 1 ? 'session' : 'sessions'}? Your current device will remain signed in.`}
                notice="All other devices will be signed out immediately."
                confirmLabel="Revoke All Others"
                isLoading={actionLoading}
                onConfirm={() => void handleRevokeOtherSessions()}
                onCancel={() => {
                    if (!actionLoading) setRevokeAllOpen(false);
                }}
            />
        </div>
    );
}
