import React, { useEffect, useState } from 'react';
import { Megaphone, AlertTriangle, AlertCircle, ChevronRight, CheckCircle2, Paperclip, ThumbsUp, Loader2, Eye, X } from 'lucide-react';
import api from '../../api';
import AnnouncementDetailModal, { AnnouncementItem } from './AnnouncementDetailModal';
import { getArchivedAnnouncementIds, archiveAnnouncementId } from './AnnouncementsTab';
import { getTabAuthItem } from '../Auth/authRedirect';

interface AnnouncementBannerProps {
    onNavigateToAnnouncements?: () => void;
    variant?: 'default' | 'strip';
}

const getUserId = (): string => {
    try {
        const token = getTabAuthItem('authToken');
        if (token && token.includes('.')) {
            const b64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
            const padded = b64.padEnd(b64.length + (4 - (b64.length % 4)) % 4, '=');
            const payload = JSON.parse(atob(padded));
            const id = payload['http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier'] || payload.sub || payload.nameid;
            if (id) return String(id);
        }
    } catch {}
    return getTabAuthItem('employeeId') || getTabAuthItem('userId') || 'default_user';
};

const getViewedStorageKey = () => `viewed_announcements_${getUserId()}`;

const getViewedAnnouncementIds = (): string[] => {
    try {
        const raw = localStorage.getItem(getViewedStorageKey());
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
};

const markAnnouncementViewed = (id: string) => {
    try {
        const key = getViewedStorageKey();
        const existing = getViewedAnnouncementIds();
        if (!existing.includes(id)) {
            const updated = [...existing, id];
            localStorage.setItem(key, JSON.stringify(updated));
        }
    } catch {}
};

const isAnnouncementExpired = (expiryDate?: string): boolean => {
    if (!expiryDate) return false;
    const t = new Date(expiryDate).getTime();
    return !Number.isNaN(t) && t < Date.now();
};

export const AnnouncementBanner: React.FC<AnnouncementBannerProps> = ({ onNavigateToAnnouncements, variant = 'default' }) => {
    const [announcements, setAnnouncements] = useState<AnnouncementItem[]>([]);
    const [dismissedIds, setDismissedIds] = useState<string[]>([]);
    const [loading, setLoading] = useState(true);
    const [acknowledging, setAcknowledging] = useState<Record<string, boolean>>({});
    const [selectedAnnouncement, setSelectedAnnouncement] = useState<AnnouncementItem | null>(null);

    const fetchActive = async () => {
        try {
            const res = await api.get('/api/Announcement/active');
            if (res.data?.isSuccess && Array.isArray(res.data?.data)) {
                const viewedIds = getViewedAnnouncementIds();
                const archivedIds = getArchivedAnnouncementIds(getUserId());
                const unviewed = (res.data.data as AnnouncementItem[]).filter(
                    a => !a.isArchived && !a.isAcknowledged && !isAnnouncementExpired(a.expiryDate) && !viewedIds.includes(a.id) && !archivedIds.includes(a.id)
                );
                setAnnouncements(unviewed);
            }
        } catch {
            // Non-blocking
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        fetchActive();

        const handleArchived = (e: any) => {
            if (e.detail?.id) {
                setAnnouncements(prev => prev.filter(item => item.id !== e.detail.id));
            }
        };

        const silentRefresh = () => {
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
            fetchActive();
        };

        const interval = setInterval(silentRefresh, 15000);
        window.addEventListener('focus', silentRefresh);
        document.addEventListener('visibilitychange', silentRefresh);
        window.addEventListener('stars:announcement-archived', handleArchived);
        return () => {
            clearInterval(interval);
            window.removeEventListener('focus', silentRefresh);
            document.removeEventListener('visibilitychange', silentRefresh);
            window.removeEventListener('stars:announcement-archived', handleArchived);
        };
    }, []);

    const handleViewAnnouncement = (a: AnnouncementItem) => {
        markAnnouncementViewed(a.id);
        setSelectedAnnouncement(a);
        setDismissedIds(prev => (prev.includes(a.id) ? prev : [...prev, a.id]));
        setAnnouncements(prev => prev.filter(item => item.id !== a.id));
    };

    const handleDismiss = (id: string, e: React.MouseEvent) => {
        e.stopPropagation();
        markAnnouncementViewed(id);
        setDismissedIds(prev => (prev.includes(id) ? prev : [...prev, id]));
        setAnnouncements(prev => prev.filter(item => item.id !== id));
    };

    const handleAcknowledge = async (id: string, e: React.MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        setAcknowledging(prev => ({ ...prev, [id]: true }));
        markAnnouncementViewed(id);
        try {
            await api.post(`/api/Announcement/${id}/acknowledge`);
            setAnnouncements(prev => prev.filter(a => a.id !== id));
        } catch {
            // Ignore error
        } finally {
            setAcknowledging(prev => ({ ...prev, [id]: false }));
        }
    };

    if (loading) return null;

    const effectiveAnnouncements = announcements.filter(a => !dismissedIds.includes(a.id));

    if (effectiveAnnouncements.length === 0) return null;

    // Show top active unviewed announcements (up to 3 latest/urgent)
    const displayList = effectiveAnnouncements.slice(0, variant === 'strip' ? 2 : 3);

    const detailModal = selectedAnnouncement && (
        <AnnouncementDetailModal
            announcement={selectedAnnouncement}
            onClose={() => setSelectedAnnouncement(null)}
            onUpdated={() => {
                fetchActive();
            }}
            onToggleArchive={(id) => {
                archiveAnnouncementId(id, getUserId());
                setAnnouncements(prev => prev.filter(item => item.id !== id));
                setSelectedAnnouncement(null);
            }}
        />
    );

    if (variant === 'strip') {
        return (
            <div style={{ paddingTop: 16, marginBottom: -8 }}>
                <div
                    style={{
                        display: 'flex',
                        alignItems: 'stretch',
                        justifyContent: 'space-between',
                        background: 'var(--s0, #FFFFFF)',
                        border: '1px solid var(--border, #E2E8F0)',
                        borderRadius: 'var(--r-md, 12px)',
                        boxShadow: 'var(--sh1, 0 1px 3px rgba(15, 23, 42, 0.04))',
                        overflow: 'hidden',
                        flexWrap: 'wrap',
                    }}
                >
                    <div
                        style={{
                            display: 'flex',
                            alignItems: 'stretch',
                            flex: 1,
                            minWidth: 0,
                            flexWrap: 'wrap',
                        }}
                    >
                        {displayList.map((a, idx) => {
                            const isUrgent = a.priority === 'Urgent';
                            const isImportant = a.priority === 'Important';
                            const isLast = idx === displayList.length - 1;

                            const itemBg = isUrgent
                                ? 'linear-gradient(90deg, rgba(239, 68, 68, 0.16) 0%, rgba(239, 68, 68, 0.06) 70%, rgba(239, 68, 68, 0.01) 100%)'
                                : isImportant
                                ? 'linear-gradient(90deg, rgba(245, 158, 11, 0.17) 0%, rgba(245, 158, 11, 0.06) 70%, rgba(245, 158, 11, 0.01) 100%)'
                                : 'linear-gradient(90deg, rgba(0, 169, 157, 0.15) 0%, rgba(0, 169, 157, 0.05) 70%, rgba(0, 169, 157, 0.01) 100%)';

                            const iconBg = isUrgent
                                ? 'rgba(239, 68, 68, 0.22)'
                                : isImportant
                                ? 'rgba(245, 158, 11, 0.24)'
                                : 'rgba(0, 169, 157, 0.18)';

                            const iconColor = isUrgent
                                ? 'var(--err, #DC2626)'
                                : isImportant
                                ? 'var(--warn, #D97706)'
                                : 'var(--teal, #00A99D)';

                            return (
                                <div
                                    key={a.id}
                                    onClick={() => handleViewAnnouncement(a)}
                                    role="button"
                                    tabIndex={0}
                                    onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') handleViewAnnouncement(a); }}
                                    style={{
                                        flex: 1,
                                        minWidth: 260,
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: 12,
                                        padding: '12px 18px',
                                        background: itemBg,
                                        borderRight: !isLast ? '1px solid var(--border, #E2E8F0)' : undefined,
                                        cursor: 'pointer',
                                        transition: 'background var(--mt-fast, 120ms) ease',
                                    }}
                                >
                                    <div
                                        style={{
                                            width: 36,
                                            height: 36,
                                            borderRadius: '50%',
                                            background: iconBg,
                                            color: iconColor,
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            flexShrink: 0,
                                        }}
                                    >
                                        {isUrgent ? <AlertCircle size={18} /> : isImportant ? <AlertTriangle size={18} /> : <Megaphone size={18} />}
                                    </div>
                                    <div style={{ flex: 1, minWidth: 0 }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 2 }}>
                                            <span
                                                className={`badge ${isUrgent ? 'badge-red' : isImportant ? 'badge-yellow' : 'badge-blue'}`}
                                                style={{
                                                    fontSize: 10,
                                                    textTransform: 'uppercase',
                                                    fontWeight: 700,
                                                    letterSpacing: '0.04em',
                                                    padding: '2px 8px',
                                                    borderRadius: 'var(--r-full, 9999px)',
                                                    flexShrink: 0,
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    lineHeight: 1.4,
                                                    background: isUrgent
                                                        ? 'var(--err-bg, rgba(220, 38, 38, 0.12))'
                                                        : isImportant
                                                        ? 'var(--warn-bg, rgba(217, 119, 6, 0.14))'
                                                        : 'var(--info-bg, rgba(2, 132, 199, 0.12))',
                                                    color: isUrgent
                                                        ? 'var(--err, #DC2626)'
                                                        : isImportant
                                                        ? '#B45309'
                                                        : 'var(--info, #0284C7)',
                                                    border: isUrgent
                                                        ? '1px solid var(--err-r, rgba(220, 38, 38, 0.25))'
                                                        : isImportant
                                                        ? '1px solid var(--warn-r, rgba(217, 119, 6, 0.28))'
                                                        : '1px solid var(--info-r, rgba(2, 132, 199, 0.25))',
                                                }}
                                            >
                                                {a.priority || 'Normal'}
                                            </span>
                                            <span
                                                style={{
                                                    fontSize: 13.5,
                                                    fontWeight: 700,
                                                    color: 'var(--tp, #0F172A)',
                                                    whiteSpace: 'nowrap',
                                                    overflow: 'hidden',
                                                    textOverflow: 'ellipsis',
                                                }}
                                            >
                                                {a.title}
                                            </span>
                                        </div>
                                        <p
                                            style={{
                                                margin: 0,
                                                fontSize: 12,
                                                color: 'var(--ts, #374151)',
                                                whiteSpace: 'nowrap',
                                                overflow: 'hidden',
                                                textOverflow: 'ellipsis',
                                            }}
                                        >
                                            {(a.content || '').replace(/[#*_`]/g, '')}
                                        </p>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={e => handleDismiss(a.id, e)}
                                        title="Mark as read and remove"
                                        aria-label="Mark announcement as read and remove"
                                        style={{
                                            width: 26,
                                            height: 26,
                                            borderRadius: '50%',
                                            border: 'none',
                                            background: 'transparent',
                                            color: 'var(--tm, #9CA3AF)',
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            cursor: 'pointer',
                                            flexShrink: 0,
                                            transition: 'background var(--mt-fast, 120ms) ease, color var(--mt-fast, 120ms) ease',
                                        }}
                                        onMouseEnter={e => {
                                            e.currentTarget.style.background = 'rgba(15, 23, 42, 0.06)';
                                            e.currentTarget.style.color = 'var(--tp, #0F172A)';
                                        }}
                                        onMouseLeave={e => {
                                            e.currentTarget.style.background = 'transparent';
                                            e.currentTarget.style.color = 'var(--tm, #9CA3AF)';
                                        }}
                                    >
                                        <X size={14} />
                                    </button>
                                </div>
                            );
                        })}
                    </div>

                    {onNavigateToAnnouncements && (
                        <div
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                padding: '10px 16px',
                                flexShrink: 0,
                            }}
                        >
                            <button
                                type="button"
                                onClick={onNavigateToAnnouncements}
                                style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 4,
                                    padding: '6px 14px',
                                    borderRadius: 'var(--r-full, 9999px)',
                                    border: '1px solid var(--border, #E2E8F0)',
                                    background: 'var(--s0, #FFFFFF)',
                                    color: 'var(--tp, #0F172A)',
                                    fontSize: 12.5,
                                    fontWeight: 600,
                                    cursor: 'pointer',
                                    boxShadow: 'var(--sh1, 0 1px 3px rgba(15, 23, 42, 0.04))',
                                    transition: 'border-color var(--mt-fast, 120ms) ease, background var(--mt-fast, 120ms) ease',
                                    whiteSpace: 'nowrap',
                                }}
                                onMouseEnter={e => {
                                    e.currentTarget.style.borderColor = 'var(--border-h, #CBD5E1)';
                                    e.currentTarget.style.background = 'var(--s1, #F7F9FF)';
                                }}
                                onMouseLeave={e => {
                                    e.currentTarget.style.borderColor = 'var(--border, #E2E8F0)';
                                    e.currentTarget.style.background = 'var(--s0, #FFFFFF)';
                                }}
                            >
                                <span>
                                    {effectiveAnnouncements.length > displayList.length
                                        ? `View All (${effectiveAnnouncements.length})`
                                        : 'View All'}
                                </span>
                                <ChevronRight size={14} />
                            </button>
                        </div>
                    )}
                </div>
                {detailModal}
            </div>
        );
    }

    return (
        <div style={{ marginBottom: 20, display: 'flex', flexDirection: 'column', gap: 10 }}>
            {displayList.map(a => {
                const isUrgent = a.priority === 'Urgent';
                const isImportant = a.priority === 'Important';

                const borderLeftColor = isUrgent
                    ? 'var(--status-failed, #ef4444)'
                    : isImportant
                    ? 'var(--status-pending, #f59e0b)'
                    : 'var(--primary, #4318ff)';

                const bgGradient = isUrgent
                    ? 'linear-gradient(135deg, rgba(239, 68, 68, 0.08) 0%, var(--bg-card) 100%)'
                    : isImportant
                    ? 'linear-gradient(135deg, rgba(245, 158, 11, 0.08) 0%, var(--bg-card) 100%)'
                    : 'linear-gradient(135deg, rgba(67, 24, 255, 0.06) 0%, var(--bg-card) 100%)';

                return (
                    <div
                        key={a.id}
                        className="card"
                        onClick={() => handleViewAnnouncement(a)}
                        style={{
                            margin: 0,
                            padding: '14px 18px',
                            borderLeft: `4px solid ${borderLeftColor}`,
                            background: bgGradient,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 16,
                            flexWrap: 'wrap',
                            boxShadow: isUrgent ? '0 4px 14px rgba(239, 68, 68, 0.12)' : undefined,
                            cursor: 'pointer',
                        }}
                    >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flex: 1, minWidth: 260 }}>
                            <div
                                style={{
                                    width: 36,
                                    height: 36,
                                    borderRadius: '50%',
                                    background: isUrgent
                                        ? 'rgba(239, 68, 68, 0.15)'
                                        : isImportant
                                        ? 'rgba(245, 158, 11, 0.15)'
                                        : 'rgba(67, 24, 255, 0.12)',
                                    color: isUrgent ? '#ef4444' : isImportant ? '#f59e0b' : 'var(--primary)',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    flexShrink: 0,
                                }}
                            >
                                {isUrgent ? <AlertCircle size={18} /> : isImportant ? <AlertTriangle size={18} /> : <Megaphone size={18} />}
                            </div>

                            <div style={{ flex: 1 }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 2 }}>
                                    <span
                                        className={`badge ${
                                            isUrgent ? 'badge-red' : isImportant ? 'badge-yellow' : 'badge-blue'
                                        }`}
                                        style={{ fontSize: 10, textTransform: 'uppercase', fontWeight: 700 }}
                                    >
                                        {a.priority || 'Normal'}
                                    </span>
                                    <h4 style={{ margin: 0, fontSize: 14, fontWeight: 700, color: 'var(--text-primary)' }}>
                                        {a.title}
                                    </h4>
                                    {a.attachmentFileName && (
                                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 11, color: 'var(--text-muted)' }}>
                                            <Paperclip size={11} /> Attachment
                                        </span>
                                    )}
                                </div>
                                <p style={{ margin: 0, fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.4, maxHeight: 38, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                    {(a.content || '').replace(/[#*_`]/g, '')}
                                </p>
                            </div>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }} onClick={e => e.stopPropagation()}>
                            <button
                                type="button"
                                className={`btn btn-sm ${a.isAcknowledged ? 'btn-success' : ''}`}
                                onClick={(e) => !a.isAcknowledged && handleAcknowledge(a.id, e)}
                                disabled={a.isAcknowledged || acknowledging[a.id]}
                                style={{ fontSize: 12, padding: '5px 10px', height: 32 }}
                                title={a.isAcknowledged ? 'You acknowledged this announcement' : 'Click to acknowledge'}
                            >
                                {acknowledging[a.id] ? (
                                    <Loader2 size={12} className="spin" />
                                ) : a.isAcknowledged ? (
                                    <CheckCircle2 size={13} />
                                ) : (
                                    <ThumbsUp size={13} />
                                )}
                                {' '}{a.isAcknowledged ? 'Acknowledged' : 'Acknowledge'}
                            </button>

                            <button
                                type="button"
                                className="btn btn-sm btn-primary"
                                onClick={() => handleViewAnnouncement(a)}
                                style={{ fontSize: 12, padding: '5px 10px', height: 32, display: 'flex', alignItems: 'center', gap: 4 }}
                            >
                                <Eye size={13} /> View
                            </button>

                            {onNavigateToAnnouncements && (
                                <button
                                    className="btn btn-sm"
                                    onClick={onNavigateToAnnouncements}
                                    style={{ fontSize: 12, padding: '5px 10px', height: 32 }}
                                >
                                    Board <ChevronRight size={13} />
                                </button>
                            )}

                            <button
                                className="btn btn-sm btn-outline"
                                onClick={(e) => handleDismiss(a.id, e)}
                                style={{ fontSize: 12, padding: '5px 8px', height: 32, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}
                                title="Dismiss from dashboard"
                                aria-label="Dismiss announcement"
                            >
                                <X size={14} />
                            </button>
                        </div>
                    </div>
                );
            })}

            {detailModal}
        </div>
    );
};

export default AnnouncementBanner;
