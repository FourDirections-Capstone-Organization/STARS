import React from 'react';
import { KpiScoringStatus } from './types';
import './KpiDrillDown.css';

const STATUS_LABELS: Record<Exclude<KpiScoringStatus, 'Scored'>, string> = {
    InsufficientData: 'Insufficient Data',
    NewHireGrace: 'New-Hire Grace'
};

interface KpiScoringBadgesProps {
    scoringStatus?: KpiScoringStatus;
    scoringStatusReason?: string;
    configurationVersion?: number;
    /** Hide the version badge where space is tight (e.g., table rows already show the config elsewhere). */
    showVersion?: boolean;
}

/** Version + eligibility badges for an evaluated employee (FR-061, FR-062, FR-065). */
export const KpiScoringBadges: React.FC<KpiScoringBadgesProps> = ({
    scoringStatus,
    scoringStatusReason,
    configurationVersion,
    showVersion = true
}) => {
    const isUnscored = scoringStatus === 'InsufficientData' || scoringStatus === 'NewHireGrace';
    if (!isUnscored && !(showVersion && configurationVersion)) return null;

    return (
        <>
            {showVersion && configurationVersion ? (
                <span
                    className="kpi-version-badge"
                    title={`Scored with KPI configuration version ${configurationVersion}`}
                    data-testid="kpi-config-version-badge"
                >
                    v{configurationVersion}
                </span>
            ) : null}
            {isUnscored && (
                <span
                    className={`kpi-scoring-status-badge kpi-scoring-status-badge--${scoringStatus === 'NewHireGrace' ? 'grace' : 'insufficient'}`}
                    title={scoringStatusReason || undefined}
                    data-testid="kpi-scoring-status-badge"
                >
                    {STATUS_LABELS[scoringStatus as Exclude<KpiScoringStatus, 'Scored'>]}
                </span>
            )}
        </>
    );
};

export const isUnscoredStatus = (status?: KpiScoringStatus): boolean =>
    status === 'InsufficientData' || status === 'NewHireGrace';
