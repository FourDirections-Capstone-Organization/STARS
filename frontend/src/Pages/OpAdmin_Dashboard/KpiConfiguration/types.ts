export interface KpiItem {
    id?: string;
    kpiConfigurationId?: string;
    name: string;
    metricCode: string;
    description?: string;
    weight: number;
    unit: string;
    targetValue: number;
    greenThreshold: number;
    amberThreshold: number;
    redThreshold: number;
    isLowerBetter: boolean;
    isCustomFormula?: boolean;
    customFormula?: string;
    order: number;
}

/** Shared calculation parameters (FR-061). Mirrors the backend KpiConfiguration columns 1:1. */
export interface KpiCalculationParameters {
    onTimeGraceWindowMinutes: number;
    excludeOnHoldTime: boolean;
    excludeCancelledTasks: boolean;
    excludeCustomerCausedFailures: boolean;
    reportingPeriodType: string;
    calendarType: string;
    fiscalYearStartMonth: number;
    minimumTaskCount: number;
    newHireGraceDays: number;
}

export const REPORTING_PERIOD_TYPES = ['Daily', 'Weekly', 'Monthly', 'Quarterly', 'Annual', 'YTD', 'Custom'] as const;
export const CALENDAR_TYPES = ['Calendar', 'Fiscal'] as const;

export const DEFAULT_CALCULATION_PARAMETERS: KpiCalculationParameters = {
    onTimeGraceWindowMinutes: 0,
    excludeOnHoldTime: true,
    excludeCancelledTasks: true,
    excludeCustomerCausedFailures: true,
    reportingPeriodType: 'Monthly',
    calendarType: 'Calendar',
    fiscalYearStartMonth: 1,
    minimumTaskCount: 0,
    newHireGraceDays: 0
};

export interface KpiConfiguration extends KpiCalculationParameters {
    id: string;
    title: string;
    description?: string;
    targetRole?: string;
    departmentId?: string;
    departmentName?: string;
    effectiveStartDate: string;
    effectiveEndDate?: string;
    isActive: boolean;
    overallGreenThreshold: number;
    overallAmberThreshold: number;
    overallRedThreshold: number;
    versionNumber: number;
    parentConfigurationId?: string;
    createdById?: string;
    createdByName?: string;
    createdAt: string;
    updatedAt: string;
    items: KpiItem[];
}

export interface KpiConfigurationFormData extends KpiCalculationParameters {
    id?: string;
    title: string;
    description: string;
    targetRole: string;
    departmentId: string;
    effectiveStartDate: string;
    effectiveEndDate: string;
    isActive: boolean;
    overallGreenThreshold: number;
    overallAmberThreshold: number;
    overallRedThreshold: number;
    /** Version being replaced when editing (edit saves as versionNumber + 1). */
    versionNumber?: number;
    items: KpiItem[];
}

export interface DepartmentOption {
    id: string;
    name: string;
}

/** Canonical roles a KPI set can be assigned to (FR-058). */
export const KPI_ROLES = ['Manager', 'Coordinator', 'Dispatcher', 'Encoder', 'Courier'] as const;

/** KPI roles plus legacy roles that may still exist on older configurations (display / normalization only). */
export const ALL_OPERATIONAL_ROLES = [...KPI_ROLES, 'Accountant'] as const;

export const ROLE_DISPLAY_LABELS: Record<string, string> = {
    Courier: 'Courier / Driver',
    Dispatcher: 'Dispatcher',
    Encoder: 'Encoder',
    Coordinator: 'Coordinator',
    Manager: 'Manager',
    Accountant: 'Accountant'
};

export const getRoleDisplayLabel = (role: string): string => {
    return ROLE_DISPLAY_LABELS[role] || role;
};

export const normalizeRoleName = (role?: string): string => {
    if (!role) return '';
    const trimmed = role.trim();
    const lower = trimmed.toLowerCase();
    if (lower === 'courier/driver' || lower === 'courier / driver' || lower === 'driver') {
        return 'Courier';
    }
    const matched = ALL_OPERATIONAL_ROLES.find(r => r.toLowerCase() === lower);
    return matched || trimmed;
};

export const normalizeStandardMetricCode = (metricCode?: string): string => {
    if (!metricCode) return '';
    const upper = metricCode.trim().toUpperCase();
    if (upper === 'COMPLETION_RATE') return 'TASK_COMPLETION_RATE';
    if (upper === 'AHT') return 'AVERAGE_HANDLING_TIME';
    return upper;
};

export interface KpiVariableDefinition {
    name: string;
    displayName: string;
    description?: string;
    category?: string;
    unit?: string;
    defaultSampleValue?: number;
    defaultValue?: number;
}

export interface FormulaTestRequest {
    formula: string;
    sampleValues?: Record<string, number>;
}

export interface FormulaTestResponse {
    isValid: boolean;
    errorMessage?: string;
    result?: number;
    variablesUsed?: string[];
    resolvedVariables?: Record<string, number>;
}

export const DEFAULT_KPI_VARIABLES: KpiVariableDefinition[] = [
    {
        name: 'total_assigned_tasks',
        displayName: 'Total Assigned Tasks',
        description: 'Total number of tasks assigned to the employee within the evaluation period.',
        category: 'Counts',
        unit: 'tasks',
        defaultSampleValue: 50.0
    },
    {
        name: 'completed_tasks',
        displayName: 'Completed Tasks',
        description: 'Number of tasks completed by the employee within the evaluation period.',
        category: 'Counts',
        unit: 'tasks',
        defaultSampleValue: 45.0
    },
    {
        name: 'on_time_tasks',
        displayName: 'On-Time Tasks',
        description: 'Number of tasks completed on or before their SLA deadline.',
        category: 'Counts',
        unit: 'tasks',
        defaultSampleValue: 40.0
    },
    {
        name: 'in_full_tasks',
        displayName: 'In-Full Tasks',
        description: 'Number of tasks completed with required attachments and documentation.',
        category: 'Counts',
        unit: 'tasks',
        defaultSampleValue: 42.0
    },
    {
        name: 'otif_tasks',
        displayName: 'OTIF Tasks',
        description: 'Number of tasks completed both on-time and in-full.',
        category: 'Counts',
        unit: 'tasks',
        defaultSampleValue: 38.0
    },
    {
        name: 'rework_tasks',
        displayName: 'Rework Tasks',
        description: 'Number of completed tasks that underwent pushback or rework transitions.',
        category: 'Counts',
        unit: 'tasks',
        defaultSampleValue: 3.0
    },
    {
        name: 'accurate_tasks',
        displayName: 'Accurate Tasks',
        description: 'Number of completed tasks executed accurately without rework transitions.',
        category: 'Counts',
        unit: 'tasks',
        defaultSampleValue: 42.0
    },
    {
        name: 'late_tasks',
        displayName: 'Late Tasks',
        description: 'Number of completed tasks completed after their revised SLA deadline.',
        category: 'Counts',
        unit: 'tasks',
        defaultSampleValue: 5.0
    },
    {
        name: 'total_handling_hours',
        displayName: 'Total Handling Hours',
        description: 'Total cycle hours spent across all completed tasks.',
        category: 'Duration',
        unit: 'hours',
        defaultSampleValue: 120.0
    },
    {
        name: 'completion_rate',
        displayName: 'Completion Rate',
        description: 'Percentage of assigned tasks completed (completed / total * 100).',
        category: 'Rates',
        unit: '%',
        defaultSampleValue: 90.0
    },
    {
        name: 'otif_rate',
        displayName: 'OTIF Rate',
        description: 'Percentage of completed tasks that were both on-time and in-full.',
        category: 'Rates',
        unit: '%',
        defaultSampleValue: 84.44
    },
    {
        name: 'accuracy_rate',
        displayName: 'Accuracy Rate',
        description: 'Percentage of completed tasks executed without rework.',
        category: 'Rates',
        unit: '%',
        defaultSampleValue: 93.33
    },
    {
        name: 'rework_rate',
        displayName: 'Rework Rate',
        description: 'Percentage of completed tasks that required rework.',
        category: 'Rates',
        unit: '%',
        defaultSampleValue: 6.67
    },
    {
        name: 'aht_hours',
        displayName: 'Average Handling Time',
        description: 'Average hours required to complete a task (total hours / completed).',
        category: 'Duration',
        unit: 'hours',
        defaultSampleValue: 2.67
    }
];

export const STANDARD_METRIC_TEMPLATES: Array<Omit<KpiItem, 'id' | 'kpiConfigurationId'>> = [
    {
        name: 'On-Time In-Full (OTIF)',
        metricCode: 'OTIF',
        description: 'Delivered strictly before revised deadline with verified attachments.',
        weight: 35,
        unit: '%',
        targetValue: 100,
        greenThreshold: 90,
        amberThreshold: 75,
        redThreshold: 60,
        isLowerBetter: false,
        order: 1
    },
    {
        name: 'Order Accuracy Rate',
        metricCode: 'ORDER_ACCURACY',
        description: 'Tasks completed without supervisor rework or pushback transitions.',
        weight: 25,
        unit: '%',
        targetValue: 100,
        greenThreshold: 90,
        amberThreshold: 80,
        redThreshold: 70,
        isLowerBetter: false,
        order: 2
    },
    {
        name: 'Task Completion Rate',
        metricCode: 'TASK_COMPLETION_RATE',
        description: 'Ratio of completed tasks against total assigned tasks.',
        weight: 20,
        unit: '%',
        targetValue: 100,
        greenThreshold: 85,
        amberThreshold: 70,
        redThreshold: 55,
        isLowerBetter: false,
        order: 3
    },
    {
        name: 'Average Handling Time (AHT)',
        metricCode: 'AVERAGE_HANDLING_TIME',
        description: 'Average task execution cycle duration from creation to completion.',
        weight: 20,
        unit: 'hrs',
        targetValue: 4.0,
        greenThreshold: 4.0,
        amberThreshold: 8.0,
        redThreshold: 12.0,
        isLowerBetter: true,
        order: 4
    }
];
