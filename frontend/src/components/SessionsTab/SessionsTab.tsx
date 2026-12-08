import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { LogOut, MapPin, Monitor, RefreshCw, Smartphone, Tablet } from 'lucide-react';
import DataTable, { DataTableColumn } from '../ui/DataTable';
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

const SESSIONS_SYNC_INTERVAL_MS = 3000;
const PAGE_SIZE_OPTIONS = [10, 20, 50];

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
    const { success, error: toastError } = useToast();

    const [sessions, setSessions] = useState<SessionItem[]>([]);
    const [loading, setLoading] = useState<boolean>(true);
    const [refreshing, setRefreshing] = useState<boolean>(false);
    const [error, setError] = useState<string>('');

    const [searchQuery, setSearchQuery] = useState<string>('');
    const [sessionsPage, setSessionsPage] = useState<number>(1);
    const [sessionsPageSize, setSessionsPageSize] = useState<number>(10);

    const [revokeTarget, setRevokeTarget] = useState<SessionItem | null>(null);
    const [revokeAllOpen, setRevokeAllOpen] = useState<boolean>(false);
    const [actionLoading, setActionLoading] = useState<boolean>(false);

    const versionRef = useRef<number | null>(null);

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
                headers: opts?.silent ? ({ 'X-Heartbeat': 'true', 'X-Passive-Poll': 'true' } as any) : undefined,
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

    const handleRefresh = () => {
        setRefreshing(true);
        void fetchSessions({ sinceVersion: null, silent: false });
    };

    useEffect(() => {
        void fetchSessions({ sinceVersion: null, silent: false });
    }, [fetchSessions]);

    // Visibility-aware 3-second instant sync using sinceVersion (0 DB queries when unchanged)
    useEffect(() => {
        const sync = () => {
            if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
            void fetchSessions({ sinceVersion: versionRef.current, silent: true });
        };

        const interval = setInterval(sync, SESSIONS_SYNC_INTERVAL_MS);

        const handleVisibility = () => {
            if (document.visibilityState === 'visible') {
                sync();
            }
        };

        document.addEventListener('visibilitychange', handleVisibility);

        return () => {
            clearInterval(interval);
            document.removeEventListener('visibilitychange', handleVisibility);
        };
    }, [fetchSessions]);

    const otherLoggedInCount = useMemo(
        () => sessions.filter((s) => s.status === 'Logged In' && !s.isCurrent).length,
        [sessions]
    );

    const filteredSessions = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        if (!q) return sessions;

        return sessions.filter((s) =>
            [s.deviceName, s.browser, s.operatingSystem, s.location, s.ipAddress || '', s.status]
                .join(' ')
                .toLowerCase()
                .includes(q)
        );
    }, [sessions, searchQuery]);

    const sessionsTotalPages = Math.max(1, Math.ceil(filteredSessions.length / sessionsPageSize));
    const safeSessionsPage = Math.min(sessionsPage, sessionsTotalPages);
    const paginatedSessions = useMemo(() => {
        const start = (safeSessionsPage - 1) * sessionsPageSize;
        return filteredSessions.slice(start, start + sessionsPageSize);
    }, [filteredSessions, safeSessionsPage, sessionsPageSize]);

    useEffect(() => {
        setSessionsPage(1);
    }, [searchQuery]);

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
            {error && <ErrorBanner message={error} />}

            <DataTable<SessionItem>
                title="Active & Recent Sessions"
                columns={columns}
                data={paginatedSessions}
                loading={loading}
                searchQuery={searchQuery}
                onSearchChange={setSearchQuery}
                searchPlaceholder="Search device, location, or IP…"
                emptyMessage="No sessions found."
                emptyIcon={<Monitor size={28} />}
                currentPage={safeSessionsPage}
                totalPages={sessionsTotalPages}
                totalRecords={filteredSessions.length}
                pageSize={sessionsPageSize}
                pageSizeOptions={PAGE_SIZE_OPTIONS}
                onPageChange={setSessionsPage}
                onPageSizeChange={(size) => {
                    setSessionsPageSize(size);
                    setSessionsPage(1);
                }}
                headerRight={
                    <div className="sessions-toolbar-actions">
                        <button
                            type="button"
                            className="sessions-refresh-btn"
                            onClick={handleRefresh}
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
                notice="This device will be notified and automatically signed out after a brief countdown."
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
                notice="All other devices will be notified and automatically signed out after a brief countdown."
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
