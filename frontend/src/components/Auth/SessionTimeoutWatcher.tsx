import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import {
    AlertTriangle,
    Check,
    Clock,
    LogOut,
    MapPin,
    Monitor,
    ShieldAlert,
    Smartphone,
    Tablet,
    X,
} from 'lucide-react';
import { useToast } from '../Toast/Toast';
import { useSessionTimeout } from './useSessionTimeout';
import { useAppNavigate } from './useAppNavigate';
import {
    SESSION_SUPERSEDED_COUNTDOWN_SECONDS,
    isDeviceLoggedIn,
    notifySessionSuperseded,
    redirectForSessionSuperseded,
    registerSessionSupersededHandler,
} from './sessionSuperseded';
import './SessionSupersededModal.css';

interface PendingLoginApproval {
    requestId: string;
    deviceName: string;
    deviceType: string;
    browser: string;
    operatingSystem: string;
    ipAddress?: string | null;
    location: string;
    createdAt: string;
    expiresAt: string;
    remainingSeconds?: number;
    deadlineMs?: number;
}

const APPROVAL_IDLE_POLL_INTERVAL_MS = 5000;
const APPROVAL_ACTIVE_POLL_INTERVAL_MS = 2000;

function resolveApprovalDeadlineMs(item: PendingLoginApproval, receivedAtMs: number): number {
    if (typeof item.remainingSeconds === 'number' && Number.isFinite(item.remainingSeconds) && item.remainingSeconds >= 0) {
        return receivedAtMs + item.remainingSeconds * 1000;
    }
    const parsed = new Date(item.expiresAt).getTime();
    return Number.isFinite(parsed) ? parsed : receivedAtMs + 120_000;
}

function getSessionEndedTitle(code?: string): string {
    if (code === 'SESSION_TIMEOUT' || code === 'SESSION_EXPIRED') {
        return 'Session Expired';
    }
    if (code === 'SESSION_REVOKED') {
        return 'Session Revoked';
    }
    return 'Signed In on Another Device';
}

function getDefaultSessionEndedMessage(code?: string): string {
    if (code === 'SESSION_TIMEOUT' || code === 'SESSION_EXPIRED') {
        return 'Your session has expired due to inactivity. Please log in again.';
    }
    if (code === 'SESSION_REVOKED') {
        return 'This session has been revoked or ended. Please log in again.';
    }
    return 'Your account was signed in on another device. For your security, this session will be logged out.';
}

function DeviceTypeIcon({ deviceType }: { deviceType?: string }) {
    const normalized = (deviceType || '').toLowerCase();
    if (normalized === 'mobile') return <Smartphone size={18} />;
    if (normalized === 'tablet') return <Tablet size={18} />;
    return <Monitor size={18} />;
}

export default function SessionTimeoutWatcher() {
    useAppNavigate();
    useSessionTimeout();
    const { success, info, error: toastError } = useToast();

    const [endedState, setEndedState] = useState<{ message: string; code?: string } | null>(null);
    const [secondsLeft, setSecondsLeft] = useState(SESSION_SUPERSEDED_COUNTDOWN_SECONDS);

    const [pendingApprovals, setPendingApprovals] = useState<PendingLoginApproval[]>([]);
    const [respondingId, setRespondingId] = useState<string | null>(null);
    const [approvalNow, setApprovalNow] = useState<number>(() => Date.now());
    const previousPendingIdsRef = useRef<string[]>([]);

    useEffect(() => {
        registerSessionSupersededHandler((msg, code) => {
            if (!isDeviceLoggedIn()) return;
            setEndedState({
                message: msg?.trim() || getDefaultSessionEndedMessage(code),
                code,
            });
            setSecondsLeft(SESSION_SUPERSEDED_COUNTDOWN_SECONDS);
        });
        return () => {
            registerSessionSupersededHandler(null);
        };
    }, []);

    useEffect(() => {
        if (!endedState) return;
        if (!isDeviceLoggedIn()) {
            setEndedState(null);
            return;
        }
        if (secondsLeft <= 0) {
            redirectForSessionSuperseded(endedState.code);
            return;
        }
        const timer = setTimeout(() => {
            setSecondsLeft((prev) => prev - 1);
        }, 1000);
        return () => clearTimeout(timer);
    }, [endedState, secondsLeft]);

    const pollPendingApprovals = useCallback(async () => {
        if (endedState) return;
        if (!isDeviceLoggedIn()) return;
        if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;

        try {
            const res = await axios.get<any>('/api/Auth/pending-login-approvals', {
                headers: { 'X-Heartbeat': 'true', 'X-Passive-Poll': 'true' } as any,
            });
            const payload = res?.data?.data ?? res?.data;
            if (Array.isArray(payload)) {
                const receivedAt = Date.now();
                const normalized: PendingLoginApproval[] = payload.map((item: PendingLoginApproval) => ({
                    ...item,
                    deadlineMs: resolveApprovalDeadlineMs(item, receivedAt),
                }));
                const nextIds = new Set(normalized.map((item) => item.requestId));
                const hadDisappeared = previousPendingIdsRef.current.some((id) => !nextIds.has(id));
                previousPendingIdsRef.current = normalized.map((item) => item.requestId);

                setPendingApprovals(normalized);
                setApprovalNow(receivedAt);

                if (hadDisappeared) {
                    window.dispatchEvent(
                        new CustomEvent('stars:session-approval-responded', {
                            detail: { synced: true },
                        })
                    );
                }
            }
        } catch (err: any) {
            if (err?.response?.status === 401 && isDeviceLoggedIn()) {
                const code = err?.response?.data?.code ?? '';
                const message = err?.response?.data?.message ?? '';
                if (
                    code === 'SESSION_REVOKED' ||
                    code === 'SESSION_SUPERSEDED' ||
                    code === 'SESSION_TIMEOUT' ||
                    code === 'SESSION_EXPIRED'
                ) {
                    notifySessionSuperseded(message, code);
                }
            }
        }
    }, [endedState]);

    const pollIntervalMs =
        pendingApprovals.length > 0 ? APPROVAL_ACTIVE_POLL_INTERVAL_MS : APPROVAL_IDLE_POLL_INTERVAL_MS;

    useEffect(() => {
        const interval = setInterval(() => {
            void pollPendingApprovals();
        }, pollIntervalMs);

        const handleVisibilityChange = () => {
            if (document.visibilityState === 'visible') {
                void pollPendingApprovals();
            }
        };

        document.addEventListener('visibilitychange', handleVisibilityChange);
        return () => {
            clearInterval(interval);
            document.removeEventListener('visibilitychange', handleVisibilityChange);
        };
    }, [pollPendingApprovals, pollIntervalMs]);

    useEffect(() => {
        if (pendingApprovals.length === 0) return;
        const timer = setInterval(() => {
            const now = Date.now();
            setApprovalNow(now);
            setPendingApprovals((prev) => {
                const next = prev.filter((item) => (item.deadlineMs ?? new Date(item.expiresAt).getTime()) > now);
                if (next.length !== prev.length) {
                    previousPendingIdsRef.current = next.map((item) => item.requestId);
                }
                return next;
            });
        }, 1000);
        return () => clearInterval(timer);
    }, [pendingApprovals.length]);

    const activeApproval = useMemo(() => {
        if (pendingApprovals.length === 0) return null;
        return (
            pendingApprovals.find(
                (item) => (item.deadlineMs ?? new Date(item.expiresAt).getTime()) > approvalNow
            ) ?? null
        );
    }, [pendingApprovals, approvalNow]);

    const handleRespondApproval = async (requestId: string, approve: boolean) => {
        if (respondingId) return;
        setRespondingId(requestId);
        try {
            await axios.post(
                `/api/Auth/login-approval/${requestId}/${approve ? 'approve' : 'deny'}`,
                {},
                { headers: { 'X-Heartbeat': 'true' } as any }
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
        } catch {
            toastError('Unable to process the login approval request. Please try again.');
        } finally {
            setRespondingId(null);
        }
    };

    if (endedState && isDeviceLoggedIn()) {
        return (
            <div
                className="session-superseded-overlay"
                role="alertdialog"
                aria-modal="true"
                aria-labelledby="session-superseded-title"
                data-testid="session-superseded-modal"
            >
                <div className="session-superseded-modal">
                    <div className="session-superseded-header">
                        <div className="session-superseded-icon">
                            <AlertTriangle size={20} />
                        </div>
                        <div>
                            <h3 id="session-superseded-title" className="session-superseded-title">
                                {getSessionEndedTitle(endedState.code)}
                            </h3>
                            <p className="session-superseded-desc">{endedState.message}</p>
                        </div>
                    </div>

                    <div className="session-superseded-countdown" data-testid="session-superseded-countdown">
                        <span>Automatically logging you out in</span>
                        <span className="session-superseded-seconds">{secondsLeft}s</span>
                    </div>

                    <div className="session-superseded-actions">
                        <button
                            type="button"
                            className="session-superseded-btn"
                            onClick={() => redirectForSessionSuperseded(endedState.code)}
                        >
                            <LogOut size={14} />
                            Log Out Now
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    if (activeApproval && isDeviceLoggedIn()) {
        const approvalSecondsLeft = Math.max(
            0,
            Math.ceil(
                ((activeApproval.deadlineMs ?? new Date(activeApproval.expiresAt).getTime()) - approvalNow) / 1000
            )
        );
        const isBusy = respondingId === activeApproval.requestId;

        return (
            <div
                className="session-superseded-overlay"
                role="dialog"
                aria-modal="true"
                aria-labelledby="login-approval-title"
                data-testid="login-approval-modal"
            >
                <div className="session-superseded-modal login-approval-modal">
                    <div className="session-superseded-header">
                        <div className="login-approval-icon">
                            <ShieldAlert size={20} />
                        </div>
                        <div>
                            <h3 id="login-approval-title" className="session-superseded-title">
                                New Device Login Request
                            </h3>
                            <p className="session-superseded-desc">
                                Another device is attempting to sign in to your STARS account. Confirm if this is you.
                            </p>
                        </div>
                    </div>

                    <div className="login-approval-details">
                        <div className="login-approval-row">
                            <span className="login-approval-row-icon">
                                <DeviceTypeIcon deviceType={activeApproval.deviceType} />
                            </span>
                            <div className="login-approval-row-text">
                                <strong className="login-approval-device">{activeApproval.deviceName}</strong>
                                <span className="login-approval-sub">
                                    {activeApproval.browser} &middot; {activeApproval.operatingSystem}
                                </span>
                            </div>
                        </div>

                        <div className="login-approval-row">
                            <span className="login-approval-row-icon">
                                <MapPin size={16} />
                            </span>
                            <div className="login-approval-row-text">
                                <span className="login-approval-location">{activeApproval.location}</span>
                                {activeApproval.ipAddress && (
                                    <span className="login-approval-ip">{activeApproval.ipAddress}</span>
                                )}
                            </div>
                        </div>
                    </div>

                    <div className="login-approval-expiry" data-testid="login-approval-countdown">
                        <span className="login-approval-expiry-label">
                            <Clock size={14} />
                            Request expires in
                        </span>
                        <span className="login-approval-expiry-seconds">{approvalSecondsLeft}s</span>
                    </div>

                    <div className="login-approval-actions">
                        <button
                            type="button"
                            className="login-approval-btn-deny"
                            disabled={isBusy}
                            onClick={() => handleRespondApproval(activeApproval.requestId, false)}
                        >
                            <X size={15} />
                            Deny
                        </button>
                        <button
                            type="button"
                            className="login-approval-btn-approve"
                            disabled={isBusy}
                            onClick={() => handleRespondApproval(activeApproval.requestId, true)}
                        >
                            <Check size={15} />
                            {isBusy ? 'Processing...' : 'Approve Login'}
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    return null;
}
