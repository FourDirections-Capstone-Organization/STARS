import React, { useState, useMemo } from 'react';
import {
    Save,
    X,
    Trash2,
    AlertCircle,
    Calculator,
    Info,
    Check,
    ChevronLeft,
    ChevronRight,
    Plus,
    Scale
} from 'lucide-react';
import {
    KpiConfigurationFormData,
    KpiItem,
    DepartmentOption,
    STANDARD_METRIC_TEMPLATES,
    KPI_ROLES,
    REPORTING_PERIOD_TYPES,
    CALENDAR_TYPES,
    DEFAULT_CALCULATION_PARAMETERS,
    getRoleDisplayLabel,
    normalizeRoleName,
    normalizeStandardMetricCode
} from './types';
import { FormulaBuilderModal } from './FormulaBuilderModal';
import './KpiConfiguration.css';

interface KpiConfigurationEditorProps {
    initialData?: KpiConfigurationFormData;
    departments: DepartmentOption[];
    onSave: (data: KpiConfigurationFormData) => Promise<void>;
    onCancel: () => void;
    isSaving: boolean;
}

/** Effective dates are evaluated in UTC by the backend (FR-062), so the "today" guard must be UTC too. */
const getTodayUtc = (): string => new Date().toISOString().split('T')[0];

const MONTH_NAMES = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
];

const createDefaultFormData = (): KpiConfigurationFormData => ({
    title: '',
    description: '',
    targetRole: '',
    departmentId: '',
    effectiveStartDate: getTodayUtc(),
    effectiveEndDate: '',
    isActive: true,
    overallGreenThreshold: 85.0,
    overallAmberThreshold: 70.0,
    overallRedThreshold: 60.0,
    ...DEFAULT_CALCULATION_PARAMETERS,
    items: []
});

const normalizeInitialFormData = (initialData?: KpiConfigurationFormData): KpiConfigurationFormData => {
    if (!initialData) {
        return createDefaultFormData();
    }
    return {
        ...createDefaultFormData(),
        ...initialData,
        targetRole: normalizeRoleName(initialData.targetRole),
        items: (initialData.items || []).map((item, idx) => ({
            ...item,
            metricCode: item.isCustomFormula ? item.metricCode : normalizeStandardMetricCode(item.metricCode),
            order: idx + 1
        }))
    };
};

/** Splits 100% across n KPIs to two decimals so the total is always exactly 100. */
const distributeWeightsEvenly = (items: KpiItem[]): KpiItem[] => {
    const n = items.length;
    if (n === 0) return items;
    const base = Math.floor((10000 / n)) / 100;
    const remainder = Math.round((100 - base * n) * 100) / 100;
    return items.map((item, idx) => ({
        ...item,
        weight: idx === n - 1 ? Math.round((base + remainder) * 100) / 100 : base,
        order: idx + 1
    }));
};

const isNonNegativeInteger = (value: number) => Number.isInteger(value) && value >= 0;

const describeItem = (item: KpiItem): string =>
    `${item.weight}% • target ${item.targetValue}${item.unit ? ` ${item.unit}` : ''} • ` +
    `G ${item.greenThreshold} / A ${item.amberThreshold} / R ${item.redThreshold} ` +
    `(${item.isLowerBetter ? 'lower is better' : 'higher is better'})`;

interface ChangeRow {
    label: string;
    before: string;
    after: string;
}

/** Before/after summary shown in the confirmation step when saving a new version (FR-062). */
const buildChangeRows = (before: KpiConfigurationFormData, after: KpiConfigurationFormData): ChangeRow[] => {
    const rows: ChangeRow[] = [];
    const push = (label: string, b: unknown, a: unknown) => {
        const bs = String(b ?? '');
        const as = String(a ?? '');
        if (bs !== as) rows.push({ label, before: bs || '—', after: as || '—' });
    };
    push('Title', before.title, after.title);
    push('Description', before.description, after.description);
    push('Active', before.isActive ? 'Yes' : 'No', after.isActive ? 'Yes' : 'No');
    push('Effective end date', before.effectiveEndDate, after.effectiveEndDate);
    push('Overall Green ≥', before.overallGreenThreshold, after.overallGreenThreshold);
    push('Overall Amber ≥', before.overallAmberThreshold, after.overallAmberThreshold);
    push('Overall Red <', before.overallRedThreshold, after.overallRedThreshold);
    push('On-time grace window (min)', before.onTimeGraceWindowMinutes, after.onTimeGraceWindowMinutes);
    push('Exclude On Hold time', before.excludeOnHoldTime, after.excludeOnHoldTime);
    push('Exclude cancelled tasks', before.excludeCancelledTasks, after.excludeCancelledTasks);
    push('Exclude customer-caused failures', before.excludeCustomerCausedFailures, after.excludeCustomerCausedFailures);
    push('Reporting period', before.reportingPeriodType, after.reportingPeriodType);
    push('Calendar', before.calendarType, after.calendarType);
    push('Fiscal year start month', before.fiscalYearStartMonth, after.fiscalYearStartMonth);
    push('Minimum task count', before.minimumTaskCount, after.minimumTaskCount);
    push('New-hire grace (days)', before.newHireGraceDays, after.newHireGraceDays);

    const beforeItems = new Map(before.items.map(i => [i.metricCode, i]));
    const afterItems = new Map(after.items.map(i => [i.metricCode, i]));
    afterItems.forEach((item, code) => {
        const prev = beforeItems.get(code);
        if (!prev) {
            rows.push({ label: `KPI ${code}`, before: 'Not configured', after: describeItem(item) });
        } else {
            push(`KPI ${code}`, describeItem(prev) + (prev.customFormula ? ` • ${prev.customFormula}` : ''),
                describeItem(item) + (item.customFormula ? ` • ${item.customFormula}` : ''));
        }
    });
    beforeItems.forEach((item, code) => {
        if (!afterItems.has(code)) {
            rows.push({ label: `KPI ${code}`, before: describeItem(item), after: 'Removed' });
        }
    });
    return rows;
};

export const KpiConfigurationEditor: React.FC<KpiConfigurationEditorProps> = ({
    initialData,
    departments,
    onSave,
    onCancel,
    isSaving
}) => {
    const initialNormalized = useMemo(() => normalizeInitialFormData(initialData), [initialData]);
    const [formData, setFormData] = useState<KpiConfigurationFormData>(initialNormalized);
    const [touched, setTouched] = useState<Record<string, boolean>>({});
    const [editingFormulaIndex, setEditingFormulaIndex] = useState<number | null>(null);
    const isCreateMode = !initialData?.id;
    const [currentStep, setCurrentStep] = useState<1 | 2 | 3>(1);
    const [attemptedNext, setAttemptedNext] = useState(false);
    const [numericDrafts, setNumericDrafts] = useState<Record<string, string>>({});
    const [showReview, setShowReview] = useState(false);

    const todayUtc = getTodayUtc();

    const getNumericInputValue = (draftKey: string, numericVal: number): string | number => {
        return Object.prototype.hasOwnProperty.call(numericDrafts, draftKey)
            ? numericDrafts[draftKey]
            : numericVal;
    };

    const handleNumericDraftChange = (
        draftKey: string,
        rawValue: string,
        commitNumber: (num: number) => void
    ) => {
        setNumericDrafts(prev => ({ ...prev, [draftKey]: rawValue }));
        if (rawValue.trim() !== '') {
            const parsed = parseFloat(rawValue);
            if (!Number.isNaN(parsed)) {
                commitNumber(parsed);
            }
        }
    };

    const handleNumericDraftBlur = (
        draftKey: string,
        commitNumber: (num: number) => void
    ) => {
        const draft = numericDrafts[draftKey];
        if (draft !== undefined) {
            const parsed = parseFloat(draft);
            commitNumber(Number.isNaN(parsed) ? 0 : parsed);
            setNumericDrafts(prev => {
                const next = { ...prev };
                delete next[draftKey];
                return next;
            });
        }
    };

    const selectedDepartment = useMemo(
        () => departments.find(d => d.id.toLowerCase() === (formData.departmentId || '').toLowerCase()),
        [departments, formData.departmentId]
    );

    // Selectable roles: the five KPI roles plus a legacy role already on the configuration being edited.
    const roleOptions = useMemo<string[]>(() => {
        const roles: string[] = [...KPI_ROLES];
        if (formData.targetRole && !roles.includes(formData.targetRole)) roles.push(formData.targetRole);
        return roles;
    }, [formData.targetRole]);

    const totalWeight = useMemo(() => {
        const sum = formData.items.reduce((acc, item) => acc + (Number(item.weight) || 0), 0);
        return Math.round(sum * 100) / 100;
    }, [formData.items]);

    const isWeightValid = useMemo(() => Math.abs(totalWeight - 100.0) < 0.01, [totalWeight]);

    const step1Errors = useMemo(() => {
        const errors: string[] = [];
        if (!formData.title.trim()) {
            errors.push('Configuration title is required.');
        }
        if (!formData.targetRole) {
            errors.push('Target role is required.');
        }
        if (!formData.effectiveStartDate) {
            errors.push('Effective start date is required.');
        } else if (formData.effectiveStartDate < todayUtc) {
            errors.push('Effective start date cannot be in the past. Changes apply only from the effective date forward.');
        }
        if (formData.effectiveEndDate && formData.effectiveStartDate) {
            if (new Date(formData.effectiveEndDate) <= new Date(formData.effectiveStartDate)) {
                errors.push('Effective end date must be strictly after the start date.');
            }
        }
        return errors;
    }, [formData.title, formData.targetRole, formData.effectiveStartDate, formData.effectiveEndDate, todayUtc]);

    const step2Errors = useMemo(() => {
        const errors: string[] = [];
        if (formData.overallGreenThreshold < formData.overallAmberThreshold ||
            formData.overallAmberThreshold < formData.overallRedThreshold) {
            errors.push(`Overall thresholds invalid: Green (${formData.overallGreenThreshold}) must be >= Amber (${formData.overallAmberThreshold}), and Amber must be >= Red (${formData.overallRedThreshold}).`);
        }
        if (!isNonNegativeInteger(formData.onTimeGraceWindowMinutes)) {
            errors.push('On-time grace window must be a whole number of minutes (0 or more).');
        }
        if (!isNonNegativeInteger(formData.minimumTaskCount)) {
            errors.push('Minimum task count must be a whole number (0 or more).');
        }
        if (!isNonNegativeInteger(formData.newHireGraceDays)) {
            errors.push('New-hire grace period must be a whole number of days (0 or more).');
        }
        if (!Number.isInteger(formData.fiscalYearStartMonth) || formData.fiscalYearStartMonth < 1 || formData.fiscalYearStartMonth > 12) {
            errors.push('Fiscal year start month must be between 1 and 12.');
        }
        return errors;
    }, [
        formData.overallGreenThreshold, formData.overallAmberThreshold, formData.overallRedThreshold,
        formData.onTimeGraceWindowMinutes, formData.minimumTaskCount, formData.newHireGraceDays, formData.fiscalYearStartMonth
    ]);

    const step3Errors = useMemo(() => {
        const errors: string[] = [];
        if (formData.items.length === 0) {
            errors.push('Add at least one KPI for the target role.');
        } else if (!isWeightValid) {
            errors.push(`Total weights must sum to exactly 100.0% (current sum is ${totalWeight}%).`);
        }

        const seenCodes = new Set<string>();
        formData.items.forEach((item, idx) => {
            if (!item.name.trim()) {
                errors.push(`KPI #${idx + 1} name is required.`);
            }
            if (!item.metricCode.trim()) {
                errors.push(`KPI #${idx + 1} code is required.`);
            } else {
                const code = item.metricCode.trim().toUpperCase();
                if (seenCodes.has(code)) {
                    errors.push(`Duplicate KPI code '${code}'.`);
                }
                seenCodes.add(code);
            }
            if (item.weight <= 0) {
                errors.push(`Weight for '${item.name || `#${idx + 1}`}' must be greater than 0.`);
            }
            if (item.targetValue < 0) {
                errors.push(`Target value for '${item.name}' cannot be negative.`);
            }
            if (item.isCustomFormula && (!item.customFormula || !item.customFormula.trim())) {
                errors.push(`Custom KPI '${item.name || `#${idx + 1}`}' requires a custom formula.`);
            }
            // Strict, non-overlapping ordering (FR-059).
            if (item.isLowerBetter) {
                if (item.greenThreshold >= item.amberThreshold || item.amberThreshold >= item.redThreshold) {
                    errors.push(`KPI '${item.name}' (lower is better): thresholds must not overlap — Green (${item.greenThreshold}) < Amber (${item.amberThreshold}) < Red (${item.redThreshold}).`);
                }
            } else {
                if (item.greenThreshold <= item.amberThreshold || item.amberThreshold <= item.redThreshold) {
                    errors.push(`KPI '${item.name}' (higher is better): thresholds must not overlap — Green (${item.greenThreshold}) > Amber (${item.amberThreshold}) > Red (${item.redThreshold}).`);
                }
            }
        });
        return errors;
    }, [formData.items, totalWeight, isWeightValid]);

    const validationErrors = useMemo(
        () => [...step1Errors, ...step2Errors, ...step3Errors],
        [step1Errors, step2Errors, step3Errors]
    );

    const displayedErrors = useMemo(() => {
        if (!isCreateMode) return validationErrors;
        if (currentStep === 1) {
            if (attemptedNext) return step1Errors;
            // Surface date problems live once the user has touched a date field.
            if (touched.effectiveStartDate || touched.effectiveEndDate) {
                return step1Errors.filter(e => e.includes('date'));
            }
            return [];
        }
        if (currentStep === 2) {
            // Avoid flashing threshold errors while a field is temporarily cleared during typing
            const isEditingNumeric = Object.values(numericDrafts).some(v => v === '');
            if (isEditingNumeric && !attemptedNext) return [];
            return step2Errors;
        }
        return step3Errors;
    }, [isCreateMode, currentStep, validationErrors, step1Errors, step2Errors, step3Errors, attemptedNext, touched.effectiveStartDate, touched.effectiveEndDate, numericDrafts]);

    const goToStep = (targetStep: 1 | 2 | 3) => {
        if (targetStep <= currentStep) {
            setAttemptedNext(false);
            setCurrentStep(targetStep);
            return;
        }
        if (targetStep >= 2 && step1Errors.length > 0) {
            setAttemptedNext(true);
            return;
        }
        if (targetStep === 3 && step2Errors.length > 0) {
            setAttemptedNext(true);
            return;
        }
        setAttemptedNext(false);
        setCurrentStep(targetStep);
    };

    const canSubmit = validationErrors.length === 0 && !isSaving;

    // Handlers
    const handleFieldChange = <K extends keyof KpiConfigurationFormData>(field: K, value: KpiConfigurationFormData[K]) => {
        setFormData(prev => ({ ...prev, [field]: value }));
        setTouched(prev => ({ ...prev, [field]: true }));
    };

    const handleItemChange = (index: number, field: keyof KpiItem, value: any) => {
        setFormData(prev => {
            const nextItems = [...prev.items];
            nextItems[index] = { ...nextItems[index], [field]: value };
            return { ...prev, items: nextItems };
        });
    };

    const handleRemoveItem = (index: number) => {
        setFormData(prev => ({
            ...prev,
            items: distributeWeightsEvenly(prev.items.filter((_, idx) => idx !== index))
        }));
    };

    const handleAddStandardMetric = (metricCode: string) => {
        if (!metricCode) return;
        const template = STANDARD_METRIC_TEMPLATES.find(t => t.metricCode === metricCode);
        if (!template) return;

        setFormData(prev => {
            if (prev.items.some(i => !i.isCustomFormula && normalizeStandardMetricCode(i.metricCode) === normalizeStandardMetricCode(metricCode))) {
                return prev;
            }
            return {
                ...prev,
                // Standard templates have fixed formulas (FR-056): never carry a custom formula.
                items: distributeWeightsEvenly([
                    ...prev.items,
                    { ...template, isCustomFormula: false, customFormula: undefined }
                ])
            };
        });
    };

    const handleAddCustomFormulaMetric = () => {
        let nextIndex = 1;
        const usedCodes = new Set(formData.items.map(i => i.metricCode.toUpperCase()));
        while (usedCodes.has(`CUSTOM_${nextIndex}`)) nextIndex++;

        const newItem: KpiItem = {
            name: `Custom KPI ${nextIndex}`,
            metricCode: `CUSTOM_${nextIndex}`,
            description: 'Custom formula calculated metric',
            weight: 0,
            unit: '%',
            targetValue: 100,
            greenThreshold: 90,
            amberThreshold: 75,
            redThreshold: 60,
            isLowerBetter: false,
            isCustomFormula: true,
            customFormula: '',
            order: formData.items.length + 1
        };

        setFormData(prev => ({
            ...prev,
            items: distributeWeightsEvenly([...prev.items, newItem])
        }));
        setEditingFormulaIndex(formData.items.length);
    };

    const handleDirectionChange = (index: number, lowerIsBetter: boolean) => {
        setFormData(prev => {
            const nextItems = [...prev.items];
            const item = nextItems[index];
            // Flip thresholds into a valid order for the new direction so the Manager starts from a legal state.
            const sorted = [item.greenThreshold, item.amberThreshold, item.redThreshold].sort((a, b) => a - b);
            const [g, a, r] = lowerIsBetter ? sorted : [...sorted].reverse();
            nextItems[index] = { ...item, isLowerBetter: lowerIsBetter, greenThreshold: g, amberThreshold: a, redThreshold: r };
            return { ...prev, items: nextItems };
        });
    };

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        if (!canSubmit) return;
        setShowReview(true); // Step B8: explicit Manager confirmation before any save.
    };

    const handleConfirmSave = async () => {
        await onSave(formData);
        setShowReview(false);
    };

    const availableTemplates = STANDARD_METRIC_TEMPLATES.filter(
        t => !formData.items.some(i => !i.isCustomFormula && normalizeStandardMetricCode(i.metricCode) === t.metricCode)
    );

    const changeRows = useMemo(
        () => (isCreateMode ? [] : buildChangeRows(initialNormalized, formData)),
        [isCreateMode, initialNormalized, formData]
    );

    const nextVersionNumber = (initialData?.versionNumber ?? 0) + 1;

    return (
        <form className="kpi-editor-card" onSubmit={handleSubmit} data-testid="kpi-configuration-editor">
            <div className="kpi-editor-header">
                <div>
                    <h2 className="kpi-editor-title">
                        {formData.id ? '✏️ Edit KPI Configuration (New Version)' : '✨ New Prospective KPI Configuration'}
                    </h2>
                    <p style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', margin: '2px 0 0' }}>
                        Assign a role, select its KPIs (weights total 100%), and set traffic-light thresholds and calculation rules.
                    </p>
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                    <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={onCancel}
                        disabled={isSaving}
                    >
                        <X size={14} /> Cancel
                    </button>
                    {(!isCreateMode || currentStep === 3) && (
                        <button
                            type="submit"
                            className="btn btn-teal btn-sm"
                            disabled={!canSubmit}
                            data-testid="save-kpi-config-btn"
                        >
                            <Save size={14} /> {isSaving ? 'Saving...' : 'Review & Save'}
                        </button>
                    )}
                </div>
            </div>

            {/* Step-by-step Wizard Stepper (Create Mode) */}
            {isCreateMode && (
                <div className="kpi-wizard-stepper" role="tablist" aria-label="KPI configuration steps">
                    {[
                        { step: 1 as const, title: '1. Role & Period' },
                        { step: 2 as const, title: '2. Thresholds & Rules' },
                        { step: 3 as const, title: '3. Role KPIs' }
                    ].map((item, idx) => {
                        const isActiveStep = currentStep === item.step;
                        const isCompleted = currentStep > item.step;
                        const statusLabel = isCompleted
                            ? 'Completed'
                            : isActiveStep
                                ? 'In progress'
                                : item.step === 3
                                    ? 'Final step'
                                    : 'Next step';
                        return (
                            <React.Fragment key={item.step}>
                                {idx > 0 && (
                                    <div className={`kpi-wizard-connector ${currentStep > idx ? 'completed' : ''}`} />
                                )}
                                <button
                                    type="button"
                                    role="tab"
                                    aria-selected={isActiveStep}
                                    className={`kpi-wizard-step ${isActiveStep ? 'active' : ''} ${isCompleted ? 'completed' : ''}`}
                                    onClick={() => goToStep(item.step)}
                                >
                                    <span className="kpi-wizard-step-num">
                                        {isCompleted ? <Check size={13} /> : item.step}
                                    </span>
                                    <span className="kpi-wizard-step-text">
                                        <span className="kpi-wizard-step-title">{item.title}</span>
                                        <span className="kpi-wizard-step-sub">{statusLabel}</span>
                                    </span>
                                </button>
                            </React.Fragment>
                        );
                    })}
                </div>
            )}

            {!isCreateMode && (
                <div className="kpi-weight-valid-alert" style={{ background: 'var(--teal-bg)', color: 'var(--teal)', border: '1px solid var(--teal-ring)' }} data-testid="versioning-notice">
                    <Info size={15} />
                    <span>
                        Saving creates <strong>version {nextVersionNumber}</strong> effective from the date below. Version {initialData?.versionNumber ?? 1} and all past evaluations remain unchanged.
                    </span>
                </div>
            )}

            {/* Validation Banner if invalid */}
            {displayedErrors.length > 0 && (
                <div className="kpi-weight-valid-alert invalid" role="alert" data-testid="validation-alert">
                    <AlertCircle size={16} />
                    <div style={{ flex: 1 }}>
                        <div style={{ fontWeight: 700, marginBottom: 2 }}>Please resolve configuration errors:</div>
                        <ul style={{ margin: 0, paddingLeft: 18, fontSize: '0.74rem' }}>
                            {displayedErrors.map((err, i) => (
                                <li key={i}>{err}</li>
                            ))}
                        </ul>
                    </div>
                </div>
            )}

            <div className={!isCreateMode ? 'kpi-editor-two-col' : undefined}>
                <div className={!isCreateMode ? 'kpi-editor-col-left' : undefined}>
            {/* Step 1: Role, Scope & Validity Period */}
            {(!isCreateMode || currentStep === 1) && (
                <>
                    <div>
                        <h4 style={{ margin: '0 0 8px', fontSize: '0.85rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                            1. Role &amp; Scope
                        </h4>
                        <div className="kpi-editor-grid-2">
                            <div className="kpi-editor-field">
                                <label className="kpi-editor-label" htmlFor="config-title-input">Configuration Title *</label>
                                <input
                                    id="config-title-input"
                                    type="text"
                                    className="kpi-editor-input"
                                    value={formData.title}
                                    placeholder="e.g., Dispatcher KPI Set — Q1 2027"
                                    onChange={e => handleFieldChange('title', e.target.value)}
                                    required
                                    data-testid="config-title-input"
                                />
                            </div>
                            <div className="kpi-editor-field">
                                <label className="kpi-editor-label" htmlFor="config-role-select">Target Role *</label>
                                <select
                                    id="config-role-select"
                                    className="kpi-editor-input"
                                    value={formData.targetRole}
                                    onChange={e => handleFieldChange('targetRole', e.target.value)}
                                    disabled={!isCreateMode}
                                    required
                                    title={!isCreateMode ? 'A new version keeps the role of the version it replaces' : undefined}
                                    data-testid="config-role-select"
                                >
                                    <option value="">Select a target role...</option>
                                    {roleOptions.map(role => (
                                        <option key={role} value={role}>{getRoleDisplayLabel(role)}</option>
                                    ))}
                                </select>
                            </div>
                        </div>

                        <div className="kpi-editor-grid-2" style={{ marginTop: 12 }}>
                            <div className="kpi-editor-field">
                                <label className="kpi-editor-label" htmlFor="config-department-select">Department Override (Optional)</label>
                                <select
                                    id="config-department-select"
                                    className="kpi-editor-input"
                                    value={formData.departmentId}
                                    onChange={e => handleFieldChange('departmentId', e.target.value)}
                                    disabled={!isCreateMode}
                                    title={!isCreateMode ? 'A new version keeps the department scope of the version it replaces' : undefined}
                                    data-testid="config-department-select"
                                >
                                    <option value="">Company-wide (all departments)</option>
                                    {departments.map(dept => (
                                        <option key={dept.id} value={dept.id}>{dept.name}</option>
                                    ))}
                                </select>
                            </div>
                            <div className="kpi-editor-field">
                                <label className="kpi-editor-label" htmlFor="config-description-input">Description / Scope Notes</label>
                                <input
                                    id="config-description-input"
                                    type="text"
                                    className="kpi-editor-input"
                                    value={formData.description}
                                    placeholder="Briefly state target performance objectives..."
                                    onChange={e => handleFieldChange('description', e.target.value)}
                                />
                            </div>
                        </div>
                    </div>

                    {/* Prospective Validity Dates */}
                    <div>
                        <h4 style={{ margin: '0 0 8px', fontSize: '0.85rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                            2. Effective Period (Prospective Only)
                        </h4>
                        <div className="kpi-editor-grid-3">
                            <div className="kpi-editor-field">
                                <label className="kpi-editor-label" htmlFor="config-start-date-input">Effective Start Date *</label>
                                <input
                                    id="config-start-date-input"
                                    type="date"
                                    className="kpi-editor-input"
                                    value={formData.effectiveStartDate}
                                    min={todayUtc}
                                    onChange={e => handleFieldChange('effectiveStartDate', e.target.value)}
                                    required
                                    data-testid="config-start-date-input"
                                />
                            </div>
                            <div className="kpi-editor-field">
                                <label className="kpi-editor-label" htmlFor="config-end-date-input">Effective End Date (Optional)</label>
                                <input
                                    id="config-end-date-input"
                                    type="date"
                                    className="kpi-editor-input"
                                    value={formData.effectiveEndDate}
                                    min={formData.effectiveStartDate || todayUtc}
                                    onChange={e => handleFieldChange('effectiveEndDate', e.target.value)}
                                    data-testid="config-end-date-input"
                                />
                            </div>
                            <div className="kpi-editor-field" style={{ justifyContent: 'center' }}>
                                <label className="kpi-editor-label">Active Status</label>
                                <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', height: 32 }}>
                                    <input
                                        type="checkbox"
                                        checked={formData.isActive}
                                        onChange={e => handleFieldChange('isActive', e.target.checked)}
                                        style={{ width: 15, height: 15, accentColor: 'var(--teal)' }}
                                        data-testid="config-is-active-checkbox"
                                    />
                                    <span style={{ fontSize: '0.78rem', fontWeight: 600 }}>Active for Period Evaluations</span>
                                </label>
                            </div>
                        </div>
                    </div>
                </>
            )}

            {/* Step 2: Overall Thresholds + Shared Calculation Parameters */}
            {(!isCreateMode || currentStep === 2) && (
                <>
                    <div>
                        <div style={{ marginBottom: 8 }}>
                            <h4 style={{ margin: 0, fontSize: '0.85rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                                3. Overall Performance Score Thresholds (Traffic-Light)
                            </h4>
                            <p style={{ margin: '2px 0 0', fontSize: '0.73rem', color: 'var(--text-secondary)' }}>
                                Cutoffs used to determine the employee's overall score tier (Green ≥ Amber ≥ Red).
                            </p>
                        </div>
                        <div className="kpi-editor-grid-3">
                            <div className="kpi-editor-field">
                                <label className="kpi-editor-label" style={{ color: 'var(--ok)' }}>
                                    🟢 Green (High / Meeting) ≥
                                </label>
                                <input
                                    type="number"
                                    step="0.5"
                                    className="kpi-editor-input"
                                    value={getNumericInputValue('overallGreenThreshold', formData.overallGreenThreshold)}
                                    onChange={e => handleNumericDraftChange('overallGreenThreshold', e.target.value, val => handleFieldChange('overallGreenThreshold', val))}
                                    onBlur={() => handleNumericDraftBlur('overallGreenThreshold', val => handleFieldChange('overallGreenThreshold', val))}
                                    data-testid="overall-green-input"
                                />
                            </div>
                            <div className="kpi-editor-field">
                                <label className="kpi-editor-label" style={{ color: 'var(--warn)' }}>
                                    🟡 Amber (Needs Improvement) ≥
                                </label>
                                <input
                                    type="number"
                                    step="0.5"
                                    className="kpi-editor-input"
                                    value={getNumericInputValue('overallAmberThreshold', formData.overallAmberThreshold)}
                                    onChange={e => handleNumericDraftChange('overallAmberThreshold', e.target.value, val => handleFieldChange('overallAmberThreshold', val))}
                                    onBlur={() => handleNumericDraftBlur('overallAmberThreshold', val => handleFieldChange('overallAmberThreshold', val))}
                                    data-testid="overall-amber-input"
                                />
                            </div>
                            <div className="kpi-editor-field">
                                <label className="kpi-editor-label" style={{ color: 'var(--err)' }}>
                                    🔴 Red (Critical / Failing) &lt;
                                </label>
                                <input
                                    type="number"
                                    step="0.5"
                                    className="kpi-editor-input"
                                    value={getNumericInputValue('overallRedThreshold', formData.overallRedThreshold)}
                                    onChange={e => handleNumericDraftChange('overallRedThreshold', e.target.value, val => handleFieldChange('overallRedThreshold', val))}
                                    onBlur={() => handleNumericDraftBlur('overallRedThreshold', val => handleFieldChange('overallRedThreshold', val))}
                                    data-testid="overall-red-input"
                                />
                            </div>
                        </div>
                    </div>

                    <div data-testid="calculation-parameters-panel">
                        <div style={{ marginBottom: 8 }}>
                            <h4 style={{ margin: 0, fontSize: '0.85rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                                4. Shared Calculation Parameters
                            </h4>
                            <p style={{ margin: '2px 0 0', fontSize: '0.73rem', color: 'var(--text-secondary)' }}>
                                Apply to every KPI in this role's set. Computed from immutable task records and status history.
                            </p>
                        </div>
                        <div className="kpi-editor-grid-3">
                            <div className="kpi-editor-field">
                                <label className="kpi-editor-label" htmlFor="param-grace-window">On-Time Grace Window (minutes)</label>
                                <input
                                    id="param-grace-window"
                                    type="number"
                                    min="0"
                                    step="1"
                                    className="kpi-editor-input"
                                    value={getNumericInputValue('param-grace', formData.onTimeGraceWindowMinutes)}
                                    onChange={e => handleNumericDraftChange('param-grace', e.target.value, val => handleFieldChange('onTimeGraceWindowMinutes', val))}
                                    onBlur={() => handleNumericDraftBlur('param-grace', val => handleFieldChange('onTimeGraceWindowMinutes', val))}
                                    data-testid="param-grace-window-input"
                                />
                            </div>
                            <div className="kpi-editor-field">
                                <label className="kpi-editor-label" htmlFor="param-min-tasks">Minimum Task Count</label>
                                <input
                                    id="param-min-tasks"
                                    type="number"
                                    min="0"
                                    step="1"
                                    className="kpi-editor-input"
                                    value={getNumericInputValue('param-min-tasks', formData.minimumTaskCount)}
                                    onChange={e => handleNumericDraftChange('param-min-tasks', e.target.value, val => handleFieldChange('minimumTaskCount', val))}
                                    onBlur={() => handleNumericDraftBlur('param-min-tasks', val => handleFieldChange('minimumTaskCount', val))}
                                    data-testid="param-min-tasks-input"
                                />
                            </div>
                            <div className="kpi-editor-field">
                                <label className="kpi-editor-label" htmlFor="param-new-hire">New-Hire Grace Period (days)</label>
                                <input
                                    id="param-new-hire"
                                    type="number"
                                    min="0"
                                    step="1"
                                    className="kpi-editor-input"
                                    value={getNumericInputValue('param-new-hire', formData.newHireGraceDays)}
                                    onChange={e => handleNumericDraftChange('param-new-hire', e.target.value, val => handleFieldChange('newHireGraceDays', val))}
                                    onBlur={() => handleNumericDraftBlur('param-new-hire', val => handleFieldChange('newHireGraceDays', val))}
                                    data-testid="param-new-hire-input"
                                />
                            </div>
                        </div>

                        <div className="kpi-editor-grid-3" style={{ marginTop: 12 }}>
                            <div className="kpi-editor-field">
                                <label className="kpi-editor-label" htmlFor="param-reporting-period">Reporting Period</label>
                                <select
                                    id="param-reporting-period"
                                    className="kpi-editor-input"
                                    value={formData.reportingPeriodType}
                                    onChange={e => handleFieldChange('reportingPeriodType', e.target.value)}
                                    data-testid="param-reporting-period-select"
                                >
                                    {REPORTING_PERIOD_TYPES.map(p => (
                                        <option key={p} value={p}>{p === 'YTD' ? 'Year to Date' : p}</option>
                                    ))}
                                </select>
                            </div>
                            <div className="kpi-editor-field">
                                <label className="kpi-editor-label" htmlFor="param-calendar-type">Year Basis</label>
                                <select
                                    id="param-calendar-type"
                                    className="kpi-editor-input"
                                    value={formData.calendarType}
                                    onChange={e => handleFieldChange('calendarType', e.target.value)}
                                    data-testid="param-calendar-type-select"
                                >
                                    {CALENDAR_TYPES.map(c => (
                                        <option key={c} value={c}>{c === 'Fiscal' ? 'Fiscal Year' : 'Calendar Year'}</option>
                                    ))}
                                </select>
                            </div>
                            <div className="kpi-editor-field">
                                <label className="kpi-editor-label" htmlFor="param-fiscal-month">Fiscal Year Starts In</label>
                                <select
                                    id="param-fiscal-month"
                                    className="kpi-editor-input"
                                    value={formData.fiscalYearStartMonth}
                                    onChange={e => handleFieldChange('fiscalYearStartMonth', parseInt(e.target.value, 10))}
                                    disabled={formData.calendarType !== 'Fiscal'}
                                    data-testid="param-fiscal-month-select"
                                >
                                    {MONTH_NAMES.map((m, idx) => (
                                        <option key={m} value={idx + 1}>{m}</option>
                                    ))}
                                </select>
                            </div>
                        </div>

                        <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', marginTop: 12 }}>
                            {([
                                ['excludeOnHoldTime', 'Exclude On Hold time', 'param-exclude-on-hold'],
                                ['excludeCancelledTasks', 'Exclude cancelled tasks', 'param-exclude-cancelled'],
                                ['excludeCustomerCausedFailures', 'Exclude customer-caused failures', 'param-exclude-customer']
                            ] as const).map(([field, label, testId]) => (
                                <label key={field} style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                                    <input
                                        type="checkbox"
                                        checked={formData[field]}
                                        onChange={e => handleFieldChange(field, e.target.checked)}
                                        style={{ width: 15, height: 15, accentColor: 'var(--teal)' }}
                                        data-testid={testId}
                                    />
                                    <span style={{ fontSize: '0.78rem', fontWeight: 600 }}>{label}</span>
                                </label>
                            ))}
                        </div>
                    </div>
                </>
            )}

                </div>
                <div className={!isCreateMode ? 'kpi-editor-col-right' : undefined}>
            {/* Step 3: KPI Selection, Weights & Thresholds */}
            {(!isCreateMode || currentStep === 3) && (
                <div>
                    {isCreateMode && (
                        <div className="kpi-wizard-summary-strip" style={{ marginBottom: 10 }}>
                            <span>
                                Config: <strong>{formData.title || 'Untitled'}</strong>
                                {formData.targetRole ? ` • Role: ${getRoleDisplayLabel(formData.targetRole)}` : ''}
                                {selectedDepartment ? ` • Dept: ${selectedDepartment.name}` : ' • Company-wide'}
                            </span>
                            <span>
                                Tiers: <strong>≥{formData.overallGreenThreshold}%</strong> / <strong>≥{formData.overallAmberThreshold}%</strong> / <strong>&lt;{formData.overallAmberThreshold}%</strong>
                            </span>
                        </div>
                    )}

                    <div style={{ marginBottom: 8 }}>
                        <h4 style={{ margin: 0, fontSize: '0.85rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                            5. Role KPIs, Weights &amp; Thresholds
                        </h4>
                        <p style={{ margin: '2px 0 0', fontSize: '0.73rem', color: 'var(--text-secondary)' }}>
                            Select the KPIs this role is evaluated on. Weights must total exactly 100%. Standard templates have fixed formulas; use a custom KPI for anything else.
                        </p>
                    </div>

                    <div className="kpi-editor-field" style={{ marginBottom: 12 }}>
                        <label className="kpi-editor-label" htmlFor="kpi-metric-select">
                            Add KPI
                        </label>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                            <select
                                id="kpi-metric-select"
                                className="kpi-editor-input"
                                style={{ flex: '1 1 320px' }}
                                value=""
                                onChange={e => handleAddStandardMetric(e.target.value)}
                                disabled={availableTemplates.length === 0}
                                data-testid="kpi-metric-select"
                            >
                                <option value="">
                                    {availableTemplates.length === 0 ? 'All standard KPIs added' : '-- Add a standard KPI template --'}
                                </option>
                                {availableTemplates.map(tmpl => (
                                    <option key={tmpl.metricCode} value={tmpl.metricCode}>
                                        {tmpl.name} ({tmpl.metricCode} • {tmpl.unit})
                                    </option>
                                ))}
                            </select>
                            <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onClick={handleAddCustomFormulaMetric}
                                style={{ fontSize: 12, borderColor: 'var(--teal)', color: 'var(--teal)', fontWeight: 600, height: 38 }}
                                data-testid="add-custom-formula-metric-btn"
                            >
                                <Plus size={14} /> <Calculator size={14} /> Add Custom Formula KPI
                            </button>
                            <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onClick={() => setFormData(prev => ({ ...prev, items: distributeWeightsEvenly(prev.items) }))}
                                disabled={formData.items.length === 0}
                                style={{ fontSize: 12, height: 38 }}
                                data-testid="distribute-weights-btn"
                            >
                                <Scale size={14} /> Distribute Weights Evenly
                            </button>
                        </div>
                    </div>

                    {/* Weight Progress Bar & Indicator */}
                    <div className="kpi-weight-summary-box">
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <span style={{ fontSize: 13, fontWeight: 700 }}>
                                Total Weight Allocation:
                            </span>
                            <span
                                style={{
                                    fontSize: 14,
                                    fontWeight: 800,
                                    color: isWeightValid ? 'var(--ok)' : 'var(--err)'
                                }}
                                data-testid="total-weight-display"
                            >
                                {totalWeight.toFixed(1)}% / 100.0%
                            </span>
                        </div>

                        <div className="kpi-weight-progress-track">
                            {formData.items.map((item, idx) => {
                                const widthPct = Math.max(0, Math.min(100, (Number(item.weight) || 0)));
                                return (
                                    <div
                                        key={idx}
                                        className="kpi-weight-progress-fill"
                                        style={{
                                            width: `${widthPct}%`,
                                            background: isWeightValid ? '#00A99D' : totalWeight > 100 ? 'var(--err)' : '#F5A623'
                                        }}
                                        title={`${item.name}: ${item.weight}%`}
                                    />
                                );
                            })}
                        </div>

                        {formData.items.length > 0 && (
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, fontSize: 11.5 }}>
                                {formData.items.map((item, idx) => (
                                    <span key={idx} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                                        <span style={{ width: 10, height: 10, borderRadius: 2, background: '#00A99D' }} />
                                        <strong>{item.metricCode}</strong>: {item.weight}%
                                        {item.isCustomFormula && (
                                            <span style={{ color: 'var(--teal)', fontSize: 10 }}>📐</span>
                                        )}
                                    </span>
                                ))}
                            </div>
                        )}
                    </div>

                    {formData.items.length === 0 ? (
                        <div
                            style={{
                                marginTop: 12,
                                padding: '20px 16px',
                                border: '1px dashed var(--border)',
                                borderRadius: 8,
                                textAlign: 'center',
                                color: 'var(--text-secondary)',
                                fontSize: 13
                            }}
                            data-testid="empty-metric-selection"
                        >
                            No KPIs selected. Add one or more KPIs from the standard templates or create a custom formula KPI.
                        </div>
                    ) : (
                        <div style={{ overflowX: 'auto', marginTop: 12 }}>
                            <table className="table-card-data-table kpi-items-table" data-testid="kpi-items-table">
                                <thead>
                                    <tr>
                                        <th style={{ width: '25%' }}>KPI Name &amp; Code</th>
                                        <th style={{ width: '12%' }}>Weight (%)</th>
                                        <th style={{ width: '13%' }}>Direction</th>
                                        <th style={{ width: '10%' }}>Target</th>
                                        <th style={{ width: '10%' }}>🟢 Green</th>
                                        <th style={{ width: '10%' }}>🟡 Amber</th>
                                        <th style={{ width: '10%' }}>🔴 Red</th>
                                        <th style={{ width: '10%', textAlign: 'center' }}>Action</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {formData.items.map((item, idx) => (
                                        <tr key={idx} data-testid={`kpi-item-row-${idx}`}>
                                            <td>
                                                <div style={{ fontWeight: 700, color: 'var(--tp)', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                                    {item.isCustomFormula ? (
                                                        <input
                                                            type="text"
                                                            className="kpi-editor-input"
                                                            style={{ height: 28, fontSize: 12, fontWeight: 700, width: 140 }}
                                                            value={item.name}
                                                            onChange={e => handleItemChange(idx, 'name', e.target.value)}
                                                            placeholder="KPI Name"
                                                            data-testid={`custom-metric-name-input-${idx}`}
                                                        />
                                                    ) : (
                                                        <span>{item.name}</span>
                                                    )}
                                                    {item.isCustomFormula ? (
                                                        <span className="kpi-badge kpi-badge-teal" style={{ fontSize: 10 }}>
                                                            Custom Formula
                                                        </span>
                                                    ) : (
                                                        <span className="kpi-badge kpi-badge-default" style={{ fontSize: 10 }} title="Standard template — fixed formula">
                                                            Fixed Formula
                                                        </span>
                                                    )}
                                                </div>
                                                <div style={{ fontSize: 11, color: 'var(--tt)', marginTop: 2 }}>
                                                    {item.isCustomFormula ? (
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 4 }}>
                                                            <input
                                                                type="text"
                                                                className="kpi-editor-input"
                                                                style={{ height: 24, fontSize: 11, width: 100 }}
                                                                value={item.metricCode}
                                                                onChange={e => handleItemChange(idx, 'metricCode', e.target.value.toUpperCase())}
                                                                placeholder="CODE"
                                                                data-testid={`custom-metric-code-input-${idx}`}
                                                            />
                                                            <input
                                                                type="text"
                                                                className="kpi-editor-input"
                                                                style={{ height: 24, fontSize: 11, width: 45 }}
                                                                value={item.unit}
                                                                onChange={e => handleItemChange(idx, 'unit', e.target.value)}
                                                                placeholder="unit"
                                                                data-testid={`custom-metric-unit-input-${idx}`}
                                                            />
                                                        </div>
                                                    ) : (
                                                        <>
                                                            <code>{item.metricCode}</code> ({item.unit})
                                                        </>
                                                    )}
                                                </div>
                                                {item.isCustomFormula && (
                                                    <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
                                                        <button
                                                            type="button"
                                                            className="btn btn-secondary btn-sm"
                                                            style={{ padding: '2px 8px', fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 4, width: 'fit-content' }}
                                                            onClick={() => setEditingFormulaIndex(idx)}
                                                            data-testid={`edit-formula-btn-${idx}`}
                                                        >
                                                            <Calculator size={12} /> {item.customFormula ? 'Edit Formula' : 'Set Formula'}
                                                        </button>
                                                        {item.customFormula && (
                                                            <div
                                                                style={{
                                                                    fontSize: 11,
                                                                    fontFamily: 'monospace',
                                                                    color: 'var(--teal)',
                                                                    maxWidth: 220,
                                                                    overflow: 'hidden',
                                                                    textOverflow: 'ellipsis',
                                                                    whiteSpace: 'nowrap'
                                                                }}
                                                                title={item.customFormula}
                                                                data-testid={`formula-preview-${idx}`}
                                                            >
                                                                <code>{item.customFormula}</code>
                                                            </div>
                                                        )}
                                                    </div>
                                                )}
                                            </td>
                                            <td>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                                    <input
                                                        type="number"
                                                        min="0"
                                                        max="100"
                                                        step="0.5"
                                                        className="kpi-editor-input"
                                                        style={{ width: 75, height: 32 }}
                                                        value={getNumericInputValue(`item-${idx}-weight`, item.weight)}
                                                        onChange={e => handleNumericDraftChange(`item-${idx}-weight`, e.target.value, val => handleItemChange(idx, 'weight', val))}
                                                        onBlur={() => handleNumericDraftBlur(`item-${idx}-weight`, val => handleItemChange(idx, 'weight', val))}
                                                        data-testid={`item-weight-input-${idx}`}
                                                    />
                                                    <span style={{ fontSize: 12, color: 'var(--tt)' }}>%</span>
                                                </div>
                                            </td>
                                            <td>
                                                {item.isCustomFormula ? (
                                                    <select
                                                        className="kpi-editor-input"
                                                        style={{ height: 32, fontSize: 12 }}
                                                        value={item.isLowerBetter ? 'lower' : 'higher'}
                                                        onChange={e => handleDirectionChange(idx, e.target.value === 'lower')}
                                                        aria-label={`Direction for ${item.name}`}
                                                        data-testid={`item-direction-select-${idx}`}
                                                    >
                                                        <option value="higher">Higher is better</option>
                                                        <option value="lower">Lower is better</option>
                                                    </select>
                                                ) : (
                                                    <span style={{ fontSize: 11.5, color: 'var(--teal)', fontWeight: 600 }}>
                                                        {item.isLowerBetter ? '▼ Lower is better' : '▲ Higher is better'}
                                                    </span>
                                                )}
                                            </td>
                                            <td>
                                                <input
                                                    type="number"
                                                    step="0.5"
                                                    className="kpi-editor-input"
                                                    style={{ width: 75, height: 32 }}
                                                    value={getNumericInputValue(`item-${idx}-targetValue`, item.targetValue)}
                                                    onChange={e => handleNumericDraftChange(`item-${idx}-targetValue`, e.target.value, val => handleItemChange(idx, 'targetValue', val))}
                                                    onBlur={() => handleNumericDraftBlur(`item-${idx}-targetValue`, val => handleItemChange(idx, 'targetValue', val))}
                                                    data-testid={`item-target-input-${idx}`}
                                                />
                                            </td>
                                            <td>
                                                <input
                                                    type="number"
                                                    step="0.5"
                                                    className="kpi-editor-input"
                                                    style={{ width: 75, height: 32, borderColor: 'var(--ok-r)' }}
                                                    value={getNumericInputValue(`item-${idx}-greenThreshold`, item.greenThreshold)}
                                                    onChange={e => handleNumericDraftChange(`item-${idx}-greenThreshold`, e.target.value, val => handleItemChange(idx, 'greenThreshold', val))}
                                                    onBlur={() => handleNumericDraftBlur(`item-${idx}-greenThreshold`, val => handleItemChange(idx, 'greenThreshold', val))}
                                                    data-testid={`item-green-input-${idx}`}
                                                />
                                            </td>
                                            <td>
                                                <input
                                                    type="number"
                                                    step="0.5"
                                                    className="kpi-editor-input"
                                                    style={{ width: 75, height: 32, borderColor: 'var(--warn-r)' }}
                                                    value={getNumericInputValue(`item-${idx}-amberThreshold`, item.amberThreshold)}
                                                    onChange={e => handleNumericDraftChange(`item-${idx}-amberThreshold`, e.target.value, val => handleItemChange(idx, 'amberThreshold', val))}
                                                    onBlur={() => handleNumericDraftBlur(`item-${idx}-amberThreshold`, val => handleItemChange(idx, 'amberThreshold', val))}
                                                    data-testid={`item-amber-input-${idx}`}
                                                />
                                            </td>
                                            <td>
                                                <input
                                                    type="number"
                                                    step="0.5"
                                                    className="kpi-editor-input"
                                                    style={{ width: 75, height: 32, borderColor: 'var(--err-r)' }}
                                                    value={getNumericInputValue(`item-${idx}-redThreshold`, item.redThreshold)}
                                                    onChange={e => handleNumericDraftChange(`item-${idx}-redThreshold`, e.target.value, val => handleItemChange(idx, 'redThreshold', val))}
                                                    onBlur={() => handleNumericDraftBlur(`item-${idx}-redThreshold`, val => handleItemChange(idx, 'redThreshold', val))}
                                                    data-testid={`item-red-input-${idx}`}
                                                />
                                            </td>
                                            <td style={{ textAlign: 'center' }}>
                                                <button
                                                    type="button"
                                                    className="btn btn-secondary btn-sm"
                                                    style={{ color: 'var(--err)', padding: '4px 8px' }}
                                                    onClick={() => handleRemoveItem(idx)}
                                                    title="Remove KPI"
                                                    data-testid={`remove-item-btn-${idx}`}
                                                >
                                                    <Trash2 size={13} />
                                                </button>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </div>
            )}
                </div>
            </div>

            {/* Bottom Actions */}
            <div className="kpi-editor-actions">
                <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={onCancel}
                    disabled={isSaving}
                >
                    <X size={14} /> Cancel
                </button>
                {isCreateMode && currentStep > 1 && (
                    <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => goToStep((currentStep - 1) as 1 | 2 | 3)}
                        disabled={isSaving}
                    >
                        <ChevronLeft size={14} /> Back
                    </button>
                )}
                {isCreateMode && currentStep < 3 ? (
                    <button
                        type="button"
                        className="btn btn-teal btn-sm"
                        disabled={
                            (currentStep === 1 && step1Errors.some(e => e.includes('date')) && Boolean(touched.effectiveStartDate || touched.effectiveEndDate)) ||
                            (currentStep === 2 && step2Errors.length > 0)
                        }
                        onClick={() => goToStep((currentStep + 1) as 1 | 2 | 3)}
                        data-testid="kpi-wizard-next-btn"
                    >
                        {currentStep === 1 ? 'Next: Thresholds & Rules' : 'Next: Role KPIs'}
                        <ChevronRight size={14} />
                    </button>
                ) : (
                    <button
                        type="submit"
                        className="btn btn-teal btn-sm"
                        disabled={!canSubmit}
                        data-testid="bottom-save-btn"
                    >
                        <Save size={14} /> {isSaving ? 'Saving Configuration...' : isCreateMode ? 'Review & Save Configuration' : `Review & Save as Version ${nextVersionNumber}`}
                    </button>
                )}
            </div>

            {/* Formula Builder Modal */}
            {editingFormulaIndex !== null && formData.items[editingFormulaIndex] && (
                <FormulaBuilderModal
                    isOpen={editingFormulaIndex !== null}
                    initialFormula={formData.items[editingFormulaIndex].customFormula || ''}
                    metricName={formData.items[editingFormulaIndex].name}
                    onApply={(newFormula) => {
                        handleItemChange(editingFormulaIndex, 'customFormula', newFormula);
                        setEditingFormulaIndex(null);
                    }}
                    onClose={() => setEditingFormulaIndex(null)}
                />
            )}

            {/* Review & Confirmation Modal (Step B7–B8) */}
            {showReview && (
                <div className="kpi-formula-modal-overlay" data-testid="kpi-review-modal" role="dialog" aria-modal="true" aria-label="Review KPI configuration">
                    <div className="kpi-formula-modal-card" style={{ maxWidth: 720 }}>
                        <div className="kpi-formula-modal-header">
                            <div>
                                <h3 className="kpi-formula-modal-title">Review &amp; Confirm</h3>
                                <p className="kpi-formula-modal-subtitle">
                                    {isCreateMode
                                        ? 'Confirm the new prospective KPI configuration below.'
                                        : `Confirm the changes below. They are saved as version ${nextVersionNumber}.`}
                                </p>
                            </div>
                        </div>
                        <div className="kpi-formula-modal-body">
                            <div className="kpi-weight-valid-alert" style={{ background: 'var(--teal-bg)', color: 'var(--teal)', border: '1px solid var(--teal-ring)' }}>
                                <Info size={15} />
                                <span>
                                    Effective <strong>{formData.effectiveStartDate}</strong>{formData.effectiveEndDate ? <> until <strong>{formData.effectiveEndDate}</strong></> : ' onward'}.
                                    {' '}Changes apply from this date forward only — past evaluations are never recalculated.
                                </span>
                            </div>

                            <div style={{ fontSize: 12.5, marginTop: 10 }} data-testid="review-summary">
                                <div><strong>Role:</strong> {getRoleDisplayLabel(formData.targetRole)}</div>
                                <div><strong>Scope:</strong> {selectedDepartment ? selectedDepartment.name : 'Company-wide'}</div>
                                <div><strong>Title:</strong> {formData.title}</div>
                                <div>
                                    <strong>Rules:</strong> grace {formData.onTimeGraceWindowMinutes} min • min tasks {formData.minimumTaskCount} • new-hire grace {formData.newHireGraceDays} d • {formData.reportingPeriodType} / {formData.calendarType}
                                </div>
                            </div>

                            {!isCreateMode && (
                                <div style={{ marginTop: 10 }} data-testid="review-changes">
                                    <h4 style={{ margin: '0 0 4px', fontSize: 13 }}>Changes from version {initialData?.versionNumber ?? 1}</h4>
                                    {changeRows.length === 0 ? (
                                        <p style={{ fontSize: 12, color: 'var(--text-secondary)', margin: 0 }}>No field changes other than the effective date.</p>
                                    ) : (
                                        <table className="table-card-data-table kpi-items-table">
                                            <thead>
                                                <tr><th>Field</th><th>Before</th><th>After</th></tr>
                                            </thead>
                                            <tbody>
                                                {changeRows.map(row => (
                                                    <tr key={row.label}>
                                                        <td>{row.label}</td>
                                                        <td style={{ color: 'var(--err)' }}>{row.before}</td>
                                                        <td style={{ color: 'var(--ok)' }}>{row.after}</td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    )}
                                </div>
                            )}

                            <div style={{ marginTop: 10 }}>
                                <h4 style={{ margin: '0 0 4px', fontSize: 13 }}>KPIs ({formData.items.length}) — total {totalWeight}%</h4>
                                <table className="table-card-data-table kpi-items-table" data-testid="review-items-table">
                                    <thead>
                                        <tr><th>KPI</th><th>Weight</th><th>Target</th><th>Green / Amber / Red</th><th>Direction</th></tr>
                                    </thead>
                                    <tbody>
                                        {formData.items.map(item => (
                                            <tr key={item.metricCode}>
                                                <td>{item.name} <code>({item.metricCode})</code></td>
                                                <td>{item.weight}%</td>
                                                <td>{item.targetValue} {item.unit}</td>
                                                <td>{item.greenThreshold} / {item.amberThreshold} / {item.redThreshold}</td>
                                                <td>{item.isLowerBetter ? 'Lower is better' : 'Higher is better'}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                        <div className="kpi-formula-modal-footer">
                            <button
                                type="button"
                                className="btn btn-secondary"
                                onClick={() => setShowReview(false)}
                                disabled={isSaving}
                                data-testid="review-back-btn"
                            >
                                Back to Editing
                            </button>
                            <button
                                type="button"
                                className="btn btn-teal"
                                onClick={handleConfirmSave}
                                disabled={isSaving}
                                data-testid="review-confirm-btn"
                            >
                                {isSaving ? 'Saving...' : isCreateMode ? 'Confirm & Save' : `Confirm & Save Version ${nextVersionNumber}`}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </form>
    );
};
