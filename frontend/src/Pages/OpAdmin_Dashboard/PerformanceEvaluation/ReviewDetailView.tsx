import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
    ArrowLeft,
    CheckCircle2,
    Clock,
    AlertTriangle,
    Shield,
    ChevronRight,
    ArrowRight,
    CornerDownLeft,
    Layers,
    FileSpreadsheet,
    Loader2,
    Calendar,
    User,
    Building,
    Award,
    RotateCcw,
    Check,
    Sparkles,
    Target,
    BarChart3,
    Search,
    Users
} from 'lucide-react';
import {
    ReviewResultDTO,
    ReviewWorkflowStatus,
    CriterionRatingSubmissionDTO
} from './types';
import {
    fetchReviewById,
    submitReviewRatings,
    transitionReviewWorkflow,
    exportReviewCsv
} from '../../../services/performanceEvaluationService';
import { RatingGrid } from './RatingGrid';
import { AiRecommendationPanel } from './AiRecommendationPanel';
import { DevelopmentPlanPanel } from './DevelopmentPlanPanel';
import { ReviewExportBar } from './ReviewExportBar';
import { CriterionComparisonChart } from './charts/CriterionComparisonChart';
import { RatingDistributionChart } from './charts/RatingDistributionChart';
import { SectionBreakdownChart } from './charts/SectionBreakdownChart';
import ConfirmationModal from '../../../components/ConfirmationModal/ConfirmationModal';
import { useToast } from '../../../components/Toast/Toast';
import SubTabNav from '../../../components/ui/SubTabNav';
import { PerformanceErrorBoundary } from './PerformanceErrorBoundary';

export interface ReviewDetailViewProps {
    reviewId: string;
    onBack: () => void;
    onReviewUpdated?: (updated: ReviewResultDTO) => void;
}

const WORKFLOW_STAGES: Array<{ status: ReviewWorkflowStatus; label: string; description: string }> = [
    { status: 'Draft', label: 'Draft', description: 'Review cycle setup and configuration' },
    { status: 'SelfAssessment', label: 'Self-Assessment', description: 'Employee self-evaluation' },
    { status: 'ManagerReview', label: 'Manager Review', description: 'Manager evaluation and rating' },
    { status: 'HrReview', label: 'HR Review', description: 'HR audit and moderation' },
    { status: 'Acknowledgment', label: 'Acknowledgment', description: 'Employee sign-off' },
    { status: 'Finalized', label: 'Finalized', description: 'Frozen historical snapshot' },
];

const NEXT_STAGE_MAP: Partial<Record<ReviewWorkflowStatus, ReviewWorkflowStatus>> = {
    Draft: 'SelfAssessment',
    SelfAssessment: 'ManagerReview',
    ManagerReview: 'HrReview',
    HrReview: 'Acknowledgment',
    Acknowledgment: 'Finalized',
};

const PREV_STAGE_MAP: Partial<Record<ReviewWorkflowStatus, ReviewWorkflowStatus>> = {
    SelfAssessment: 'Draft',
    ManagerReview: 'SelfAssessment',
    HrReview: 'ManagerReview',
    Acknowledgment: 'HrReview',
};

export const ReviewDetailView: React.FC<ReviewDetailViewProps> = ({
    reviewId,
    onBack,
    onReviewUpdated
}) => {
    let toastMethods = { success: (_m: string) => {}, error: (_m: string) => {} };
    try {
        const t = useToast();
        if (t) {
            toastMethods = { success: t.success, error: t.error };
        }
    } catch {
        // Fallback outside ToastProvider
    }
    const { success, error } = toastMethods;

    const [review, setReview] = useState<ReviewResultDTO | null>(null);
    const [loading, setLoading] = useState<boolean>(true);
    const [apiError, setApiError] = useState<string>('');
    const [isSavingRatings, setIsSavingRatings] = useState<boolean>(false);
    const [isTransitioning, setIsTransitioning] = useState<boolean>(false);
    const [isHeaderExporting, setIsHeaderExporting] = useState<boolean>(false);
    const [selectedEmployeeId, setSelectedEmployeeId] = useState<string>('');
    const [employeeSearchQuery, setEmployeeSearchQuery] = useState<string>('');
    const [activeDetailTab, setActiveDetailTab] = useState<'ratings' | 'ai' | 'plan' | 'charts'>('ratings');

    // Chart filter state (Step 11: re-render on date/scope filter change)
    const [chartStartDate, setChartStartDate] = useState<string>('');
    const [chartEndDate, setChartEndDate] = useState<string>('');
    const [chartScopeFilter, setChartScopeFilter] = useState<string>('ALL');

    // Confirmation modal for workflow transition
    const [confirmModal, setConfirmModal] = useState<{
        isOpen: boolean;
        targetStatus: ReviewWorkflowStatus | null;
        title: string;
        description: string;
        confirmLabel: string;
        variant: 'info' | 'warning' | 'danger';
    }>({
        isOpen: false,
        targetStatus: null,
        title: '',
        description: '',
        confirmLabel: 'Confirm',
        variant: 'info'
    });

    const [transitionComment, setTransitionComment] = useState<string>('');

    const loadReview = useCallback(async () => {
        if (!reviewId) return;
        setLoading(true);
        setApiError('');
        try {
            let data: ReviewResultDTO | null = null;
            const isLocalMockEnabled =
                import.meta.env.DEV &&
                import.meta.env.VITE_LOCAL_MOCK_PERFORMANCE_REVIEWS === 'true';

            if (isLocalMockEnabled && reviewId.startsWith('mock-rev-')) {
                const mockModulePath = './performanceReviewLocalMockData.ts';
                const mod = await import(/* @vite-ignore */ mockModulePath);
                data = mod.getMockReviewDetail?.(reviewId) ?? null;
            } else {
                data = await fetchReviewById(reviewId);
            }

            if (!data) {
                throw new Error('Performance review not found.');
            }
            setReview(data);
            if (data?.employees && data.employees.length > 0 && !selectedEmployeeId) {
                setSelectedEmployeeId(data.employees[0].employeeId);
            }
            if (typeof data?.periodStart === 'string' && !chartStartDate) {
                setChartStartDate(data.periodStart.slice(0, 10));
            }
            if (typeof data?.periodEnd === 'string' && !chartEndDate) {
                setChartEndDate(data.periodEnd.slice(0, 10));
            }
            onReviewUpdated?.(data);
        } catch (err: any) {
            const msg = err.response?.data?.message || err.message || 'Failed to load review details.';
            setApiError(msg);
            error(msg);
        } finally {
            setLoading(false);
        }
    }, [reviewId, onReviewUpdated, error, selectedEmployeeId, chartStartDate, chartEndDate]);

    useEffect(() => {
        loadReview();
    }, [reviewId]);

    const currentEmployee = useMemo(() => {
        return review?.employees?.find(e => e.employeeId === selectedEmployeeId) || review?.employees?.[0];
    }, [review?.employees, selectedEmployeeId]);

    const filteredSidebarEmployees = useMemo(() => {
        const list = review?.employees || [];
        if (!employeeSearchQuery.trim()) return list;
        const q = employeeSearchQuery.toLowerCase();
        return list.filter(
            e =>
                e.employeeName?.toLowerCase().includes(q) ||
                e.jobPositionTitle?.toLowerCase().includes(q) ||
                e.role?.toLowerCase().includes(q) ||
                e.employeeNumber?.toLowerCase().includes(q)
        );
    }, [review?.employees, employeeSearchQuery]);

    const getInitials = (name?: string | null) => {
        if (!name) return 'ST';
        const parts = name.trim().split(/\s+/);
        if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
        return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
    };

    // Reset chart filters back to original review dates and all scopes
    const handleResetChartFilters = useCallback(() => {
        setChartStartDate(typeof review?.periodStart === 'string' ? review.periodStart.slice(0, 10) : '');
        setChartEndDate(typeof review?.periodEnd === 'string' ? review.periodEnd.slice(0, 10) : '');
        setChartScopeFilter('ALL');
    }, [review?.periodStart, review?.periodEnd]);

    // Filter review data for charts based on date/scope filters (re-renders without extra API calls)
    const filteredReviewForCharts = useMemo(() => {
        if (!review) return review;
        let filteredEmployees = review.employees || [];

        if (chartScopeFilter && chartScopeFilter !== 'ALL') {
            filteredEmployees = filteredEmployees.filter(
                e => e.role === chartScopeFilter || e.jobPositionTitle === chartScopeFilter || e.departmentName === chartScopeFilter
            );
        }

        return {
            ...review,
            periodStart: chartStartDate || review.periodStart,
            periodEnd: chartEndDate || review.periodEnd,
            employees: filteredEmployees
        };
    }, [review, chartScopeFilter, chartStartDate, chartEndDate]);

    // Header export handler
    const handleHeaderExportCsv = async () => {
        if (!review?.reviewId || isHeaderExporting) return;
        setIsHeaderExporting(true);
        try {
            await exportReviewCsv(review.reviewId);
            success('Performance review CSV exported successfully.');
        } catch (err: any) {
            const msg = err.response?.data?.message || err.message || 'Failed to export CSV.';
            error(msg);
        } finally {
            setIsHeaderExporting(false);
        }
    };

    // Handle ratings submission
    const handleSaveRatings = async (employeeId: string, ratings: CriterionRatingSubmissionDTO[]) => {
        setIsSavingRatings(true);
        try {
            const updated = await submitReviewRatings(reviewId, {
                employeeId,
                ratings
            });
            setReview(updated);
            success('Evaluation ratings saved successfully.');
            onReviewUpdated?.(updated);
        } catch (err: any) {
            const msg = err.response?.data?.message || err.message || 'Failed to save ratings.';
            error(msg);
            throw err;
        } finally {
            setIsSavingRatings(false);
        }
    };

    // Trigger transition modal
    const requestTransition = (targetStatus: ReviewWorkflowStatus) => {
        if (targetStatus === 'Finalized') {
            setConfirmModal({
                isOpen: true,
                targetStatus,
                title: 'Finalize Performance Review Cycle',
                description: 'Finalizing this review will freeze all employee scores into an immutable snapshot. Template changes and rating adjustments will no longer have any effect. Are you sure you want to finalize?',
                confirmLabel: 'Finalize & Freeze Scores',
                variant: 'warning'
            });
        } else if (targetStatus === 'Draft') {
            setConfirmModal({
                isOpen: true,
                targetStatus,
                title: 'Return Review to Draft',
                description: 'Returning to Draft will permit structural changes, but ratings cannot be submitted until the review returns to Self-Assessment or Manager Review. Continue?',
                confirmLabel: 'Return to Draft',
                variant: 'warning'
            });
        } else {
            const stageLabel = WORKFLOW_STAGES.find(s => s.status === targetStatus)?.label || targetStatus;
            setConfirmModal({
                isOpen: true,
                targetStatus,
                title: `Advance Workflow to ${stageLabel}`,
                description: `This will advance the performance evaluation cycle to the '${stageLabel}' stage. Team members with relevant permissions will be able to proceed.`,
                confirmLabel: `Advance to ${stageLabel}`,
                variant: 'info'
            });
        }
    };

    const handleConfirmTransition = async () => {
        if (!confirmModal.targetStatus) return;
        setIsTransitioning(true);
        try {
            await transitionReviewWorkflow(reviewId, {
                targetStatus: confirmModal.targetStatus,
                transitionComment: transitionComment || undefined
            });
            success(`Review transitioned to ${confirmModal.targetStatus} successfully.`);
            setConfirmModal(prev => ({ ...prev, isOpen: false, targetStatus: null }));
            setTransitionComment('');
            await loadReview();
        } catch (err: any) {
            const msg = err.response?.data?.message || err.message || 'Workflow transition failed.';
            error(msg);
        } finally {
            setIsTransitioning(false);
        }
    };

    if (!reviewId) {
        return (
            <div className="pe-error-card">
                <AlertTriangle size={32} color="#ee5d50" />
                <h4>Invalid Review</h4>
                <p>No valid review ID was specified.</p>
                <button type="button" className="pe-btn pe-btn-secondary" onClick={onBack}>
                    <ArrowLeft size={16} />
                    Back to Performance Reviews
                </button>
            </div>
        );
    }

    if (loading) {
        return (
            <div className="pe-loading-state">
                <Loader2 className="pe-spinner" size={32} />
                <p>Loading performance review details and calculated scores...</p>
            </div>
        );
    }

    if (apiError || !review) {
        return (
            <div className="pe-error-card">
                <AlertTriangle size={32} color="#ee5d50" />
                <h4>Unable to Load Review</h4>
                <p>{apiError || 'The requested performance review could not be found.'}</p>
                <button type="button" className="pe-btn pe-btn-secondary" onClick={onBack}>
                    <ArrowLeft size={16} />
                    Back to Performance Reviews
                </button>
            </div>
        );
    }

    const currentStageIndex = WORKFLOW_STAGES.findIndex(s => s.status === review.status);
    const nextStatus = NEXT_STAGE_MAP[review.status];
    const prevStatus = PREV_STAGE_MAP[review.status];
    const nextStageLabel = nextStatus ? WORKFLOW_STAGES.find(s => s.status === nextStatus)?.label : null;
    const prevStageLabel = prevStatus ? WORKFLOW_STAGES.find(s => s.status === prevStatus)?.label : null;

    return (
        <PerformanceErrorBoundary onReset={onBack}>
            <div className="pe-review-detail-container pe-detail-compact">
                {/* Top Navigation & Action Header */}
                <div className="pe-detail-nav-bar">
                    <button type="button" className="pe-back-button" onClick={onBack}>
                        <ArrowLeft size={16} />
                        <span>Back to Reviews</span>
                    </button>

                    <div className="pe-detail-action-buttons">
                        <button
                            type="button"
                            className="pe-btn pe-btn-secondary pe-btn-sm"
                            onClick={handleHeaderExportCsv}
                            disabled={isHeaderExporting}
                            data-testid="header-export-csv-btn"
                            title="Export Review Ratings and Scores to CSV"
                        >
                            {isHeaderExporting ? (
                                <>
                                    <Loader2 className="pe-spinner" size={14} />
                                    <span>Exporting...</span>
                                </>
                            ) : (
                                <>
                                    <FileSpreadsheet size={14} />
                                    <span>Export CSV</span>
                                </>
                            )}
                        </button>

                        {prevStatus && !review.isFinalized && (
                            <button
                                type="button"
                                className="pe-btn pe-btn-secondary pe-btn-sm"
                                onClick={() => requestTransition(prevStatus)}
                                disabled={isTransitioning}
                            >
                                <CornerDownLeft size={14} />
                                Send Back to {prevStageLabel}
                            </button>
                        )}

                        {nextStatus && (
                            <button
                                type="button"
                                className="pe-btn pe-btn-primary pe-btn-sm"
                                onClick={() => requestTransition(nextStatus)}
                                disabled={isTransitioning}
                                data-testid="advance-stage-btn"
                            >
                                {isTransitioning ? (
                                    <>
                                        <Loader2 className="pe-spinner" size={14} />
                                        Transitioning...
                                    </>
                                ) : (
                                    <>
                                        <span>Advance to {nextStageLabel}</span>
                                        <ArrowRight size={14} />
                                    </>
                                )}
                            </button>
                        )}
                    </div>
                </div>

                {/* Two-Column Workspace: Left Employee & Overview Sidebar + Right Main Column */}
                <div className="pe-detail-workspace">
                    {/* Left Column: Select Employee + Review Overview */}
                    <aside className="pe-detail-emp-sidebar" aria-label="Employee Selection and Review Overview">
                        {/* Select Employee Card */}
                        <div className="pe-emp-sidebar-card">
                            <div className="pe-emp-sidebar-header">
                                <Users size={14} color="var(--teal, #00A99D)" />
                                <span>Select Employee</span>
                            </div>

                            <div className="pe-emp-search-box">
                                <Search size={13} className="pe-emp-search-icon" />
                                <input
                                    type="text"
                                    placeholder="Search employee..."
                                    value={employeeSearchQuery}
                                    onChange={e => setEmployeeSearchQuery(e.target.value)}
                                />
                            </div>

                            <div className="pe-emp-list">
                                {filteredSidebarEmployees.length === 0 ? (
                                    <div className="pe-emp-list-empty">No matching employees</div>
                                ) : (
                                    filteredSidebarEmployees.map(emp => {
                                        const isSelected = (currentEmployee?.employeeId || '') === emp.employeeId;
                                        return (
                                            <button
                                                key={emp.employeeId}
                                                type="button"
                                                className={`pe-emp-list-item ${isSelected ? 'is-selected' : ''}`}
                                                onClick={() => setSelectedEmployeeId(emp.employeeId)}
                                            >
                                                <span className="pe-emp-avatar">{getInitials(emp.employeeName)}</span>
                                                <div className="pe-emp-item-info">
                                                    <span className="pe-emp-item-name">{emp.employeeName}</span>
                                                    <span className="pe-emp-item-role">
                                                        {emp.jobPositionTitle || emp.role || 'Staff'}
                                                    </span>
                                                </div>
                                                <span className="pe-emp-item-score">
                                                    {Number(emp.finalScore ?? 0).toFixed(1)}
                                                </span>
                                                <ChevronRight size={13} className="pe-emp-item-arrow" />
                                            </button>
                                        );
                                    })
                                )}
                            </div>
                        </div>
                    </aside>

                    {/* Right Column: Banner + Overall Score + Workflow Progress */}
                    <div className="pe-detail-main-col">
                        {/* Selected Employee / Review Banner Card */}
                        <div className="pe-detail-header-card">
                            <div className="pe-banner-left">
                                <div className="pe-banner-identity-row">
                                    <span className="pe-emp-avatar pe-emp-avatar-xl">
                                        {getInitials(currentEmployee?.employeeName || review.title)}
                                    </span>
                                    <div className="pe-detail-header-main">
                                        <h2 className="pe-detail-review-title">
                                            {currentEmployee?.employeeName || review.title}
                                        </h2>
                                        <p className="pe-detail-review-desc">
                                            <span>{review.title}</span>
                                            {currentEmployee?.jobPositionTitle && (
                                                <span>{` • ${currentEmployee.jobPositionTitle}`}</span>
                                            )}
                                        </p>
                                    </div>
                                </div>

                                <div className="pe-detail-meta-chips">
                                    {review.departmentName && (
                                        <span className="pe-meta-chip">
                                            <Building size={12} /> Dept: <strong>{review.departmentName}</strong>
                                        </span>
                                    )}
                                    {review.reviewerName && (
                                        <span className="pe-meta-chip">
                                            <User size={12} /> Reviewer: <strong>{review.reviewerName}</strong>
                                        </span>
                                    )}
                                    <span className="pe-meta-chip">
                                        <Calendar size={12} /> Period: <strong>{typeof review.periodStart === 'string' ? review.periodStart.slice(0, 10) : ''}</strong> to <strong>{typeof review.periodEnd === 'string' ? review.periodEnd.slice(0, 10) : ''}</strong>
                                    </span>
                                </div>
                            </div>

                            <div className="pe-banner-right">
                                <div className="pe-overall-score-box">
                                    <span className="pe-overall-score-label">Overall Score</span>
                                    <div className="pe-overall-score-row">
                                        <span className="pe-overall-score-value">
                                            {Number(currentEmployee?.finalScore ?? review.overallScore ?? 0).toFixed(1)}
                                        </span>
                                        <span className="pe-overall-score-max">/ 100</span>
                                    </div>
                                    <div className="pe-overall-rating-tag">
                                        <Award size={12} />
                                        <span>{currentEmployee?.ratingLabel || review.overallRating || 'Unassigned'}</span>
                                    </div>
                                </div>
                                <span className={`pe-workflow-badge pe-stage-${(review.status || 'Draft').toLowerCase()}`}>
                                    {review.status || 'Draft'}
                                </span>
                                {review.isFinalized && (
                                    <span className="pe-badge pe-badge-finalized">
                                        <Shield size={11} /> Frozen Snapshot
                                    </span>
                                )}
                            </div>
                        </div>

                        {/* Horizontal Workflow Progression Bar */}
                        <div className="pe-workflow-stepper-card">
                            <div className="pe-stepper-title-row">
                                <span className="pe-stepper-header-title">
                                    <Clock size={14} /> Workflow Progression
                                </span>
                                <span className="pe-current-stage-indicator">
                                    Stage {currentStageIndex >= 0 ? currentStageIndex + 1 : 1} of {WORKFLOW_STAGES.length}: <strong>{review.status}</strong>
                                </span>
                            </div>

                            <div className="pe-stepper-stages-bar">
                                {WORKFLOW_STAGES.map((stage, idx) => {
                                    const isPast = idx < currentStageIndex;
                                    const isCurrent = idx === currentStageIndex;
                                    const isUpcoming = idx > currentStageIndex;

                                    return (
                                        <div
                                            key={stage.status}
                                            className={`pe-step-node ${isPast ? 'pe-step-completed' : ''} ${isCurrent ? 'pe-step-active' : ''} ${isUpcoming ? 'pe-step-upcoming' : ''}`}
                                        >
                                            <div className="pe-step-circle">
                                                {isPast ? <Check size={12} /> : (idx + 1)}
                                            </div>
                                            <div className="pe-step-label-wrap">
                                                <span className="pe-step-label">{stage.label}</span>
                                                <span className="pe-step-desc">{stage.description}</span>
                                            </div>
                                            {idx < WORKFLOW_STAGES.length - 1 && (
                                                <div className={`pe-step-connector ${isPast ? 'pe-connector-completed' : ''}`} />
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                        </div>

                        {/* Overall KPI Performance Card under Workflow Progression */}
                        {(() => {
                            const kpiSection = currentEmployee?.sections?.find(
                                s => s.isKpiSection || /overall\s*kpi/i.test(s.sectionTitle || '')
                            );
                            if (!kpiSection) return null;
                            return (
                                <div className="pe-section-card pe-section-kpi" data-testid="pe-overall-kpi-card">
                                    <div className="pe-section-card-header">
                                        <div className="pe-section-title-wrap">
                                            <div>
                                                <div className="pe-section-heading-row">
                                                    <h4 className="pe-section-name">Overall KPI Performance</h4>
                                                    <span className="pe-badge pe-badge-kpi">
                                                        <BarChart3 size={12} /> Automated KPI Section
                                                    </span>
                                                </div>
                                                <div className="pe-section-meta-row">
                                                    <span>Weight: <strong>{kpiSection.weight ?? 0}%</strong> of total</span>
                                                    <span className="pe-bullet">•</span>
                                                    <span>
                                                        Section Score: <strong>{(kpiSection.score ?? 0).toFixed(1)} / 100</strong> (Weighted: <strong>{(kpiSection.weightedScore ?? 0).toFixed(1)}%</strong>)
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                    <div className="pe-kpi-summary-box">
                                        <div className="pe-kpi-box-header">
                                            <span className="pe-kpi-box-title">
                                                <BarChart3 size={15} color="var(--teal, #00A99D)" />
                                                STARS Calculation Engine Performance Snapshot (Read-Only)
                                            </span>
                                            <span className="pe-kpi-live-badge">Live KPI Pass-Through: {(kpiSection.score ?? 0).toFixed(1)}</span>
                                        </div>
                                        <p className="pe-kpi-box-description">
                                            Scores in this section are calculated automatically by the STARS calculation engine based on logged operational tasks, punctuality, and SLA accuracy over the evaluation window.
                                        </p>
                                        {kpiSection.kpiMetrics && kpiSection.kpiMetrics.length > 0 && (
                                            <div className="pe-kpi-metrics-grid">
                                                {kpiSection.kpiMetrics.map((km: any, kmIdx: number) => {
                                                    const metricCode = km.metricCode || '';
                                                    const metricName = km.metricName || km.name || metricCode || 'KPI Metric';
                                                    const actualVal = km.actualValue ?? km.value ?? 0;
                                                    const targetVal = km.targetValue ?? km.target ?? 0;
                                                    const scoreVal = km.score ?? km.actualValue ?? km.weightedScore ?? 0;
                                                    const unit = km.unit || '';
                                                    return (
                                                        <div key={metricCode || kmIdx} className="pe-kpi-metric-card">
                                                            <div className="pe-kpi-metric-header">
                                                                <span className="pe-kpi-metric-name">{metricName}</span>
                                                                <span className="pe-kpi-metric-code">{metricCode}</span>
                                                            </div>
                                                            <div className="pe-kpi-metric-values">
                                                                <div>
                                                                    <span className="pe-metric-sublabel">Actual</span>
                                                                    <span className="pe-metric-num">{actualVal} {unit}</span>
                                                                </div>
                                                                <div>
                                                                    <span className="pe-metric-sublabel">Target</span>
                                                                    <span className="pe-metric-num">{targetVal} {unit}</span>
                                                                </div>
                                                                <div>
                                                                    <span className="pe-metric-sublabel">Score</span>
                                                                    <span className="pe-metric-score-tag">{Number(scoreVal).toFixed(1)}%</span>
                                                                </div>
                                                            </div>
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        )}
                                    </div>
                                </div>
                            );
                        })()}
                    </div>
                </div>

                {/* Detail Navigation Sub-Tabs */}
                        <SubTabNav
                            className="tasks-subtab-nav pe-subtab-nav"
                            tabs={[
                                { key: 'ratings', label: 'Evaluation Ratings', icon: <FileSpreadsheet size={14} />, testId: 'detail-tab-ratings' },
                                { key: 'ai', label: 'AI Recommendations', icon: <Sparkles size={14} />, testId: 'detail-tab-ai' },
                                { key: 'plan', label: 'Development Plan', icon: <Target size={14} />, testId: 'detail-tab-plan' },
                                { key: 'charts', label: 'Charts & Analytics', icon: <BarChart3 size={14} />, testId: 'detail-tab-charts' },
                            ]}
                            activeTab={activeDetailTab}
                            onTabChange={key => setActiveDetailTab(key as 'ratings' | 'ai' | 'plan' | 'charts')}
                        />

                        {/* Full-Width Active Subtab Content */}
                        <div className="pe-detail-body-section">
                    {activeDetailTab === 'ratings' && (
                        <RatingGrid
                            review={review}
                            selectedEmployeeId={selectedEmployeeId}
                            onEmployeeChange={setSelectedEmployeeId}
                            onSaveRatings={handleSaveRatings}
                            isSaving={isSavingRatings}
                            isReadOnly={review.isFinalized}
                            hideKpiSummaryBox={Boolean(
                                currentEmployee?.sections?.some(
                                    s => s.isKpiSection || /overall\s*kpi/i.test(s.sectionTitle || '')
                                )
                            )}
                        />
                    )}

                    {activeDetailTab === 'ai' && (
                        <AiRecommendationPanel
                            reviewId={review.reviewId}
                            employeeId={selectedEmployeeId || review.employees?.[0]?.employeeId || ''}
                            employeeName={currentEmployee?.employeeName}
                            templateId={review.templateId}
                            employees={review.employees}
                            onEmployeeChange={setSelectedEmployeeId}
                            onNavigateToPlan={() => setActiveDetailTab('plan')}
                        />
                    )}

                    {activeDetailTab === 'plan' && (
                        <DevelopmentPlanPanel
                            reviewId={review.reviewId}
                            employeeId={selectedEmployeeId || review.employees?.[0]?.employeeId || ''}
                            employeeName={currentEmployee?.employeeName}
                            employees={review.employees}
                            onEmployeeChange={setSelectedEmployeeId}
                        />
                    )}

                    {activeDetailTab === 'charts' && (
                        <div className="pe-charts-view-container" data-testid="pe-charts-view">
                            <ReviewExportBar
                                review={review}
                                startDate={chartStartDate}
                                endDate={chartEndDate}
                                onStartDateChange={setChartStartDate}
                                onEndDateChange={setChartEndDate}
                                scopeFilter={chartScopeFilter}
                                onScopeFilterChange={setChartScopeFilter}
                                onResetFilters={handleResetChartFilters}
                            />
                            <div className="pe-charts-grid">
                                <CriterionComparisonChart
                                    review={filteredReviewForCharts || review}
                                    selectedEmployeeId={selectedEmployeeId}
                                    onEmployeeChange={setSelectedEmployeeId}
                                />
                                <RatingDistributionChart
                                    review={filteredReviewForCharts || review}
                                />
                                <SectionBreakdownChart
                                    review={filteredReviewForCharts || review}
                                    selectedEmployeeId={selectedEmployeeId}
                                    onEmployeeChange={setSelectedEmployeeId}
                                />
                            </div>
                        </div>
                    )}
                </div>

                {/* Transition Confirmation Modal */}
                <ConfirmationModal
                    isOpen={confirmModal.isOpen}
                    variant={confirmModal.variant}
                    title={confirmModal.title}
                    description={confirmModal.description}
                    confirmLabel={confirmModal.confirmLabel}
                    cancelLabel="Cancel"
                    onConfirm={handleConfirmTransition}
                    onCancel={() => setConfirmModal(prev => ({ ...prev, isOpen: false, targetStatus: null }))}
                />
            </div>
        </PerformanceErrorBoundary>
    );
};
