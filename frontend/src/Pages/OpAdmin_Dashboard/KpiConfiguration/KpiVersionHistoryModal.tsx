import React, { useEffect, useState } from 'react';
import { X, Loader2, AlertCircle, History } from 'lucide-react';
import api from '../../../api';
import { KpiConfiguration, getRoleDisplayLabel } from './types';
import './KpiConfiguration.css';

interface KpiVersionHistoryModalProps {
    targetRole: string;
    departmentId?: string;
    departmentName?: string;
    onClose: () => void;
}

const formatDate = (value?: string) => (value ? new Date(value).toLocaleDateString() : 'Ongoing');

/** Immutable version history for one role (FR-062). Fetched on demand, never on page mount. */
export const KpiVersionHistoryModal: React.FC<KpiVersionHistoryModalProps> = ({
    targetRole,
    departmentId,
    departmentName,
    onClose
}) => {
    const [versions, setVersions] = useState<KpiConfiguration[]>([]);
    const [loading, setLoading] = useState(true);
    const [errorMessage, setErrorMessage] = useState('');

    useEffect(() => {
        let isMounted = true;
        const params: Record<string, string> = { targetRole };
        if (departmentId) params.departmentId = departmentId;

        api.get('/api/kpi/configurations/history', params)
            .then(res => {
                if (!isMounted) return;
                const list = res.data?.data ?? res.data;
                setVersions(Array.isArray(list) ? list : []);
            })
            .catch((err: any) => {
                if (!isMounted) return;
                setErrorMessage(err.response?.data?.message || 'Failed to load version history.');
            })
            .finally(() => {
                if (isMounted) setLoading(false);
            });

        return () => {
            isMounted = false;
        };
    }, [targetRole, departmentId]);

    return (
        <div className="kpi-formula-modal-overlay" data-testid="kpi-version-history-modal" role="dialog" aria-modal="true" aria-label="KPI version history">
            <div className="kpi-formula-modal-card" style={{ maxWidth: 760 }}>
                <div className="kpi-formula-modal-header">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <div className="kpi-formula-icon-box">
                            <History size={20} color="var(--teal)" />
                        </div>
                        <div>
                            <h3 className="kpi-formula-modal-title">Version History</h3>
                            <p className="kpi-formula-modal-subtitle">
                                {getRoleDisplayLabel(targetRole)} • {departmentName || 'Company-wide'}
                            </p>
                        </div>
                    </div>
                    <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={onClose}
                        title="Close"
                        data-testid="close-version-history-btn"
                    >
                        <X size={16} />
                    </button>
                </div>

                <div className="kpi-formula-modal-body">
                    {loading ? (
                        <div style={{ textAlign: 'center', padding: 24 }}>
                            <Loader2 size={24} className="spin" style={{ color: 'var(--teal)' }} />
                        </div>
                    ) : errorMessage ? (
                        <div className="kpi-weight-valid-alert invalid" role="alert">
                            <AlertCircle size={16} /> <span>{errorMessage}</span>
                        </div>
                    ) : versions.length === 0 ? (
                        <p style={{ fontSize: 13, color: 'var(--text-secondary)' }}>No versions found for this role.</p>
                    ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }} data-testid="version-history-list">
                            {versions.map(v => (
                                <div key={v.id} className="kpi-card" style={{ padding: 12 }} data-testid={`version-row-${v.versionNumber}`}>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                        <strong>Version {v.versionNumber} — {v.title}</strong>
                                        <span className={`kpi-badge ${v.isActive ? 'kpi-badge-active' : 'kpi-badge-inactive'}`}>
                                            {v.isActive ? 'Active' : 'Inactive'}
                                        </span>
                                    </div>
                                    <div style={{ fontSize: 12, color: 'var(--text-secondary)', margin: '4px 0' }}>
                                        Effective {formatDate(v.effectiveStartDate)} → {formatDate(v.effectiveEndDate)}
                                        {v.createdByName ? ` • by ${v.createdByName}` : ''}
                                    </div>
                                    <div className="kpi-card-items-list">
                                        {(v.items || []).map(item => (
                                            <span key={item.metricCode} className="kpi-metric-tag" title={item.name}>
                                                {item.metricCode} ({item.weight}%)
                                            </span>
                                        ))}
                                    </div>
                                    <div style={{ fontSize: 11.5, color: 'var(--tt)', marginTop: 6 }}>
                                        Grace {v.onTimeGraceWindowMinutes} min • Min tasks {v.minimumTaskCount} • New-hire grace {v.newHireGraceDays} d • {v.reportingPeriodType}/{v.calendarType}
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>

                <div className="kpi-formula-modal-footer">
                    <button type="button" className="btn btn-secondary" onClick={onClose}>
                        Close
                    </button>
                </div>
            </div>
        </div>
    );
};
