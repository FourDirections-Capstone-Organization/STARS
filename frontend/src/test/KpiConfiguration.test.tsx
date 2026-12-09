import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { KpiConfigurationTab } from '../Pages/OpAdmin_Dashboard/KpiConfiguration/KpiConfigurationTab';
import { KpiConfigurationEditor } from '../Pages/OpAdmin_Dashboard/KpiConfiguration/KpiConfigurationEditor';
import { FormulaBuilderModal, resetKpiVariablesCache } from '../Pages/OpAdmin_Dashboard/KpiConfiguration/FormulaBuilderModal';
import {
    KpiConfiguration,
    DepartmentOption,
    STANDARD_METRIC_TEMPLATES,
    KpiVariableDefinition,
    DEFAULT_KPI_VARIABLES,
    DEFAULT_CALCULATION_PARAMETERS
} from '../Pages/OpAdmin_Dashboard/KpiConfiguration/types';
import { ToastProvider } from '../components/Toast/Toast';
import api from '../api';
import { clearKpiScopeCache, clearKpiTemplatesCache } from '../Pages/OpAdmin_Dashboard/KpiDrillDown/KpiDrillDownView';

vi.mock('../api');
vi.mock('../Pages/OpAdmin_Dashboard/KpiDrillDown/KpiDrillDownView', () => ({
    clearKpiScopeCache: vi.fn(),
    clearKpiTemplatesCache: vi.fn()
}));

// The formula variable list is cached at module level; reset so each test controls its own fetch.
beforeEach(() => {
    resetKpiVariablesCache();
});

const mockDepartments: DepartmentOption[] = [
    { id: 'dept-1', name: 'Logistics Operations' },
    { id: 'dept-2', name: 'Sorting Hub' }
];

const mockConfigurations: KpiConfiguration[] = ([
    {
        id: '00000000-0000-0000-0000-000000000001',
        title: 'Default Logistics Operations KPI',
        description: 'Standard baseline logistics performance metrics',
        targetRole: undefined,
        departmentId: undefined,
        departmentName: undefined,
        effectiveStartDate: '2026-01-01T00:00:00Z',
        effectiveEndDate: undefined,
        isActive: true,
        overallGreenThreshold: 85.0,
        overallAmberThreshold: 70.0,
        overallRedThreshold: 60.0,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
        items: [
            {
                name: 'On-Time In-Full (OTIF)',
                metricCode: 'OTIF',
                weight: 35.0,
                unit: '%',
                targetValue: 100.0,
                greenThreshold: 90.0,
                amberThreshold: 75.0,
                redThreshold: 60.0,
                isLowerBetter: false,
                order: 1
            },
            {
                name: 'Order Accuracy Rate',
                metricCode: 'ORDER_ACCURACY',
                weight: 25.0,
                unit: '%',
                targetValue: 100.0,
                greenThreshold: 90.0,
                amberThreshold: 80.0,
                redThreshold: 70.0,
                isLowerBetter: false,
                order: 2
            },
            {
                name: 'Task Completion Rate',
                metricCode: 'TASK_COMPLETION_RATE',
                weight: 20.0,
                unit: '%',
                targetValue: 100.0,
                greenThreshold: 85.0,
                amberThreshold: 70.0,
                redThreshold: 55.0,
                isLowerBetter: false,
                order: 3
            },
            {
                name: 'Average Handling Time (AHT)',
                metricCode: 'AVERAGE_HANDLING_TIME',
                weight: 20.0,
                unit: 'hrs',
                targetValue: 4.0,
                greenThreshold: 4.0,
                amberThreshold: 8.0,
                redThreshold: 12.0,
                isLowerBetter: true,
                order: 4
            }
        ]
    },
    {
        id: '22222222-2222-2222-2222-222222222222',
        title: 'Courier Express Q4 Configuration',
        description: 'High velocity dispatch performance model',
        targetRole: 'Courier',
        departmentId: 'dept-1',
        departmentName: 'Logistics Operations',
        effectiveStartDate: '2026-10-01T00:00:00Z',
        effectiveEndDate: '2026-12-31T00:00:00Z',
        isActive: true,
        overallGreenThreshold: 90.0,
        overallAmberThreshold: 75.0,
        overallRedThreshold: 65.0,
        createdAt: '2026-10-01T00:00:00Z',
        updatedAt: '2026-10-01T00:00:00Z',
        items: [
            {
                name: 'On-Time In-Full (OTIF)',
                metricCode: 'OTIF',
                weight: 50.0,
                unit: '%',
                targetValue: 100.0,
                greenThreshold: 95.0,
                amberThreshold: 80.0,
                redThreshold: 65.0,
                isLowerBetter: false,
                order: 1
            },
            {
                name: 'Order Accuracy Rate',
                metricCode: 'ORDER_ACCURACY',
                weight: 50.0,
                unit: '%',
                targetValue: 100.0,
                greenThreshold: 95.0,
                amberThreshold: 85.0,
                redThreshold: 75.0,
                isLowerBetter: false,
                order: 2
            }
        ]
    }
] as any[]).map(c => ({ versionNumber: 1, ...DEFAULT_CALCULATION_PARAMETERS, ...c })) as KpiConfiguration[];

const mockVariables: KpiVariableDefinition[] = [
    {
        name: 'total_assigned_tasks',
        displayName: 'Total Assigned Tasks',
        description: 'Total tasks assigned.',
        category: 'Counts',
        unit: 'tasks',
        defaultSampleValue: 50.0
    },
    {
        name: 'completed_tasks',
        displayName: 'Completed Tasks',
        description: 'Number of completed tasks.',
        category: 'Counts',
        unit: 'tasks',
        defaultSampleValue: 45.0
    },
    {
        name: 'otif_tasks',
        displayName: 'OTIF Tasks',
        description: 'Tasks on time and in full.',
        category: 'Counts',
        unit: 'tasks',
        defaultSampleValue: 38.0
    },
    {
        name: 'total_handling_hours',
        displayName: 'Total Handling Hours',
        description: 'Total hours.',
        category: 'Duration',
        unit: 'hours',
        defaultSampleValue: 120.0
    },
    {
        name: 'completion_rate',
        displayName: 'Completion Rate',
        description: 'Percentage completed.',
        category: 'Rates',
        unit: '%',
        defaultSampleValue: 90.0
    }
];

describe('KpiConfigurationTab', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        (api.get as any).mockImplementation((url: string) => {
            if (url === '/api/kpi/configurations') {
                return Promise.resolve({
                    data: {
                        isSuccess: true,
                        data: mockConfigurations
                    }
                });
            }
            if (url === '/api/kpi/formula/variables') {
                return Promise.resolve({
                    data: {
                        isSuccess: true,
                        data: mockVariables
                    }
                });
            }
            return Promise.resolve({ data: { isSuccess: true, data: [] } });
        });
    });

    const renderWithToast = (ui: React.ReactElement) => {
        return render(<ToastProvider>{ui}</ToastProvider>);
    };

    it('renders configuration list with cards and badges', async () => {
        renderWithToast(<KpiConfigurationTab departments={mockDepartments} />);

        expect(screen.getByText(/KPI Weighting & Threshold Configurations/i)).toBeInTheDocument();
        expect(screen.getByTestId('create-kpi-config-btn')).toBeInTheDocument();

        await waitFor(() => {
            expect(screen.getByText('Default Logistics Operations KPI')).toBeInTheDocument();
            expect(screen.getByText('Courier Express Q4 Configuration')).toBeInTheDocument();
        });

        expect(screen.getByText('System Default')).toBeInTheDocument();
        expect(screen.getAllByText('Courier / Driver').length).toBeGreaterThan(0);
    });

    it('filters configurations by search text', async () => {
        renderWithToast(<KpiConfigurationTab departments={mockDepartments} />);

        await waitFor(() => {
            expect(screen.getByText('Default Logistics Operations KPI')).toBeInTheDocument();
        });

        const searchInput = screen.getByTestId('kpi-search-input');
        fireEvent.change(searchInput, { target: { value: 'Courier Express' } });

        expect(screen.getByText('Courier Express Q4 Configuration')).toBeInTheDocument();
        expect(screen.queryByText('Default Logistics Operations KPI')).not.toBeInTheDocument();
    });

    it('switches to editor mode when clicking New Configuration', async () => {
        renderWithToast(<KpiConfigurationTab departments={mockDepartments} />);

        const createBtn = screen.getByTestId('create-kpi-config-btn');
        fireEvent.click(createBtn);

        expect(screen.getByTestId('kpi-configuration-editor')).toBeInTheDocument();
        expect(screen.getByText(/New Prospective KPI Configuration/i)).toBeInTheDocument();
    });

    it('loads only the configuration list on mount (no roster, job-position or department-role calls)', async () => {
        renderWithToast(<KpiConfigurationTab departments={mockDepartments} />);

        await waitFor(() => {
            expect(screen.getByText('Courier Express Q4 Configuration')).toBeInTheDocument();
        });

        const urls = (api.get as any).mock.calls.map((c: any[]) => c[0]);
        expect(urls).toEqual(['/api/kpi/configurations']);
    });

    it('offers exactly the five KPI roles in the role filter, independent of department', async () => {
        renderWithToast(<KpiConfigurationTab departments={mockDepartments} />);

        await waitFor(() => {
            expect(screen.getByText('Default Logistics Operations KPI')).toBeInTheDocument();
        });

        const roleFilter = screen.getByTestId('kpi-filter-role') as HTMLSelectElement;
        const before = Array.from(roleFilter.options).map(o => o.value);
        expect(before).toEqual(['', 'Manager', 'Coordinator', 'Dispatcher', 'Encoder', 'Courier']);

        fireEvent.change(screen.getByTestId('kpi-filter-department'), { target: { value: 'dept-2' } });
        expect(Array.from(roleFilter.options).map(o => o.value)).toEqual(before);
    });

    it('shows only the current version of a role set and a version badge', async () => {
        const v1 = { ...mockConfigurations[1], id: 'v1-id', title: 'Courier KPI v1', versionNumber: 1 };
        const v2 = { ...mockConfigurations[1], id: 'v2-id', title: 'Courier KPI v2', versionNumber: 2, parentConfigurationId: 'v1-id' };
        (api.get as any).mockImplementation((url: string) =>
            Promise.resolve({ data: { isSuccess: true, data: url === '/api/kpi/configurations' ? [v2, v1] : [] } })
        );

        renderWithToast(<KpiConfigurationTab departments={mockDepartments} />);

        await waitFor(() => {
            expect(screen.getByText('Courier KPI v2')).toBeInTheDocument();
        });
        expect(screen.queryByText('Courier KPI v1')).not.toBeInTheDocument();
        expect(screen.getByTestId('version-badge-v2-id')).toHaveTextContent('v2');
    });

    it('opens the on-demand version history for a role', async () => {
        const history = [
            { ...mockConfigurations[1], id: 'v2-id', title: 'Courier KPI v2', versionNumber: 2, parentConfigurationId: 'v1-id' },
            { ...mockConfigurations[1], id: 'v1-id', title: 'Courier KPI v1', versionNumber: 1 }
        ];
        (api.get as any).mockImplementation((url: string) => {
            if (url === '/api/kpi/configurations') {
                return Promise.resolve({ data: { isSuccess: true, data: [history[0]] } });
            }
            if (url === '/api/kpi/configurations/history') {
                return Promise.resolve({ data: { isSuccess: true, data: history } });
            }
            return Promise.resolve({ data: { isSuccess: true, data: [] } });
        });

        renderWithToast(<KpiConfigurationTab departments={mockDepartments} />);

        await waitFor(() => {
            expect(screen.getByTestId('history-config-btn-v2-id')).toBeInTheDocument();
        });
        fireEvent.click(screen.getByTestId('history-config-btn-v2-id'));

        await waitFor(() => {
            expect(screen.getByTestId('version-row-1')).toBeInTheDocument();
            expect(screen.getByTestId('version-row-2')).toBeInTheDocument();
        });
        expect((api.get as any)).toHaveBeenCalledWith('/api/kpi/configurations/history', {
            targetRole: 'Courier',
            departmentId: 'dept-1'
        });
    });

    it('saves an edit as a new version via PUT after confirmation and clears the scope cache', async () => {
        (api.put as any).mockResolvedValue({ data: { isSuccess: true, message: 'saved as version 2' } });
        renderWithToast(<KpiConfigurationTab departments={mockDepartments} />);

        await waitFor(() => {
            expect(screen.getByTestId('edit-config-btn-22222222-2222-2222-2222-222222222222')).toBeInTheDocument();
        });
        fireEvent.click(screen.getByTestId('edit-config-btn-22222222-2222-2222-2222-222222222222'));

        expect(screen.getByTestId('versioning-notice')).toHaveTextContent('version 2');
        fireEvent.click(screen.getByTestId('kpi-wizard-next-btn'));
        fireEvent.change(screen.getByTestId('param-grace-window-input'), { target: { value: '15' } });
        fireEvent.click(screen.getByTestId('save-kpi-config-btn'));

        // Nothing is saved until the Manager confirms.
        expect(api.put).not.toHaveBeenCalled();
        fireEvent.click(screen.getByTestId('review-confirm-btn'));

        await waitFor(() => {
            expect(api.put).toHaveBeenCalledTimes(1);
        });
        const [url, payload] = (api.put as any).mock.calls[0];
        expect(url).toBe('/api/kpi/configurations/22222222-2222-2222-2222-222222222222');
        expect(payload.onTimeGraceWindowMinutes).toBe(15);
        expect(payload.effectiveStartDate.startsWith(new Date().toISOString().split('T')[0])).toBe(true);
        expect(clearKpiScopeCache).toHaveBeenCalled();
        // EC-10: the Reports template catalog is invalidated together with the scope cache.
        expect(clearKpiTemplatesCache).toHaveBeenCalled();
    });
});

describe('KpiConfigurationEditor', () => {
    const handleSave = vi.fn().mockResolvedValue(undefined);
    const handleCancel = vi.fn();

    beforeEach(() => {
        vi.clearAllMocks();
        (api.get as any).mockResolvedValue({
            data: {
                isSuccess: true,
                data: mockVariables
            }
        });
    });

    const renderEditor = (initialData?: any) =>
        render(
            <KpiConfigurationEditor
                initialData={initialData}
                departments={mockDepartments}
                onSave={handleSave}
                onCancel={handleCancel}
                isSaving={false}
            />
        );

    const goToKpiStep = (role = 'Courier') => {
        fireEvent.change(screen.getByTestId('config-title-input'), { target: { value: 'Role Set' } });
        fireEvent.change(screen.getByTestId('config-role-select'), { target: { value: role } });
        fireEvent.click(screen.getByTestId('kpi-wizard-next-btn')); // Step 2
        fireEvent.click(screen.getByTestId('kpi-wizard-next-btn')); // Step 3
    };

    it('is role-first: all five roles selectable, department optional, no API calls on mount', () => {
        renderEditor();

        const roleSelect = screen.getByTestId('config-role-select') as HTMLSelectElement;
        expect(roleSelect).not.toBeDisabled();
        expect(Array.from(roleSelect.options).map(o => o.value).filter(Boolean)).toEqual([
            'Manager', 'Coordinator', 'Dispatcher', 'Encoder', 'Courier'
        ]);

        const deptSelect = screen.getByTestId('config-department-select') as HTMLSelectElement;
        expect(deptSelect).not.toBeDisabled();
        expect(deptSelect.options[0].text).toMatch(/Company-wide/i);
        expect(api.get).not.toHaveBeenCalled();

        // Department is optional: a role-only set can reach the KPI step.
        goToKpiStep('Dispatcher');
        expect(screen.getByTestId('empty-metric-selection')).toBeInTheDocument();
        expect(screen.getByTestId('total-weight-display')).toHaveTextContent('0.0% / 100.0%');

        const metricSelect = screen.getByTestId('kpi-metric-select') as HTMLSelectElement;
        expect(Array.from(metricSelect.options).map(o => o.value).filter(Boolean)).toEqual([
            'OTIF', 'ORDER_ACCURACY', 'TASK_COMPLETION_RATE', 'AVERAGE_HANDLING_TIME'
        ]);
        expect(screen.getByTestId('save-kpi-config-btn')).toBeDisabled();
    });

    it('supports multiple KPIs per role with even weight distribution that always totals 100%', () => {
        renderEditor();
        goToKpiStep();

        const metricSelect = screen.getByTestId('kpi-metric-select');
        fireEvent.change(metricSelect, { target: { value: 'OTIF' } });
        expect(screen.getByTestId('item-weight-input-0')).toHaveValue(100);

        fireEvent.change(metricSelect, { target: { value: 'ORDER_ACCURACY' } });
        expect(screen.getAllByTestId(/^kpi-item-row-/)).toHaveLength(2);
        expect(screen.getByTestId('item-weight-input-0')).toHaveValue(50);
        expect(screen.getByTestId('item-weight-input-1')).toHaveValue(50);

        fireEvent.change(metricSelect, { target: { value: 'AVERAGE_HANDLING_TIME' } });
        expect(screen.getAllByTestId(/^kpi-item-row-/)).toHaveLength(3);
        expect(screen.getByTestId('total-weight-display')).toHaveTextContent('100.0% / 100.0%');

        // An added template is no longer offered again.
        const remaining = Array.from((metricSelect as HTMLSelectElement).options).map(o => o.value).filter(Boolean);
        expect(remaining).toEqual(['TASK_COMPLETION_RATE']);

        fireEvent.click(screen.getByTestId('remove-item-btn-2'));
        expect(screen.getAllByTestId(/^kpi-item-row-/)).toHaveLength(2);
        expect(screen.getByTestId('total-weight-display')).toHaveTextContent('100.0% / 100.0%');
        expect(screen.getByTestId('save-kpi-config-btn')).not.toBeDisabled();
    });

    it('enforces the 100% weight total and blocks saving otherwise', () => {
        renderEditor();
        goToKpiStep();

        const metricSelect = screen.getByTestId('kpi-metric-select');
        fireEvent.change(metricSelect, { target: { value: 'OTIF' } });
        fireEvent.change(metricSelect, { target: { value: 'ORDER_ACCURACY' } });

        fireEvent.change(screen.getByTestId('item-weight-input-0'), { target: { value: '70' } });
        expect(screen.getByTestId('total-weight-display')).toHaveTextContent('120.0% / 100.0%');
        expect(screen.getByText(/Total weights must sum to exactly 100.0%/i)).toBeInTheDocument();
        expect(screen.getByTestId('save-kpi-config-btn')).toBeDisabled();

        fireEvent.change(screen.getByTestId('item-weight-input-0'), { target: { value: '60' } });
        fireEvent.change(screen.getByTestId('item-weight-input-1'), { target: { value: '40' } });
        expect(screen.getByTestId('save-kpi-config-btn')).not.toBeDisabled();
    });

    it('rejects overlapping or inverted thresholds for both directions', () => {
        renderEditor();
        goToKpiStep();

        fireEvent.change(screen.getByTestId('kpi-metric-select'), { target: { value: 'OTIF' } });
        // Higher is better: Green must be strictly above Amber.
        fireEvent.change(screen.getByTestId('item-amber-input-0'), { target: { value: '90' } });
        expect(screen.getByText(/higher is better\): thresholds must not overlap/i)).toBeInTheDocument();
        expect(screen.getByTestId('save-kpi-config-btn')).toBeDisabled();
        fireEvent.change(screen.getByTestId('item-amber-input-0'), { target: { value: '75' } });
        expect(screen.getByTestId('save-kpi-config-btn')).not.toBeDisabled();

        // Lower is better (AHT): Green < Amber < Red.
        fireEvent.change(screen.getByTestId('kpi-metric-select'), { target: { value: 'AVERAGE_HANDLING_TIME' } });
        fireEvent.change(screen.getByTestId('item-green-input-1'), { target: { value: '9' } });
        expect(screen.getByText(/lower is better\): thresholds must not overlap/i)).toBeInTheDocument();
        expect(screen.getByTestId('save-kpi-config-btn')).toBeDisabled();
    });

    it('standard templates keep a fixed formula; only custom KPIs get a direction toggle', () => {
        renderEditor();
        goToKpiStep();

        fireEvent.change(screen.getByTestId('kpi-metric-select'), { target: { value: 'OTIF' } });
        fireEvent.click(screen.getByTestId('add-custom-formula-metric-btn'));
        fireEvent.click(screen.getByTestId('cancel-formula-btn'));

        expect(screen.queryByTestId('item-direction-select-0')).not.toBeInTheDocument();
        expect(screen.queryByTestId('edit-formula-btn-0')).not.toBeInTheDocument();
        expect(screen.getByText('Fixed Formula')).toBeInTheDocument();

        const direction = screen.getByTestId('item-direction-select-1') as HTMLSelectElement;
        fireEvent.change(direction, { target: { value: 'lower' } });
        expect(direction.value).toBe('lower');
        // Thresholds are re-ordered into a legal Green < Amber < Red state for the new direction.
        expect(Number((screen.getByTestId('item-green-input-1') as HTMLInputElement).value)).toBeLessThan(
            Number((screen.getByTestId('item-red-input-1') as HTMLInputElement).value)
        );
    });

    it('guards the effective start date: min is today and past dates are rejected', () => {
        renderEditor();
        const today = new Date().toISOString().split('T')[0];

        const startDateInput = screen.getByTestId('config-start-date-input') as HTMLInputElement;
        expect(startDateInput.min).toBe(today);

        fireEvent.change(screen.getByTestId('config-title-input'), { target: { value: 'Past Plan' } });
        fireEvent.change(screen.getByTestId('config-role-select'), { target: { value: 'Courier' } });
        fireEvent.change(startDateInput, { target: { value: '2020-01-01' } });

        expect(screen.getByText(/Effective start date cannot be in the past/i)).toBeInTheDocument();
        expect(screen.getByTestId('kpi-wizard-next-btn')).toBeDisabled();
    });

    it('validates end date ordering', () => {
        renderEditor();
        const today = new Date().toISOString().split('T')[0];
        fireEvent.change(screen.getByTestId('config-title-input'), { target: { value: 'Dates' } });
        fireEvent.change(screen.getByTestId('config-start-date-input'), { target: { value: today } });
        fireEvent.change(screen.getByTestId('config-end-date-input'), { target: { value: '2020-01-01' } });

        expect(screen.getByText(/Effective end date must be strictly after the start date/i)).toBeInTheDocument();
        expect(screen.getByTestId('kpi-wizard-next-btn')).toBeDisabled();
    });

    it('exposes shared calculation parameters with FR-061 defaults and validates them', () => {
        renderEditor();
        fireEvent.change(screen.getByTestId('config-title-input'), { target: { value: 'Params' } });
        fireEvent.change(screen.getByTestId('config-role-select'), { target: { value: 'Encoder' } });
        fireEvent.click(screen.getByTestId('kpi-wizard-next-btn'));

        expect(screen.getByTestId('calculation-parameters-panel')).toBeInTheDocument();
        expect(screen.getByTestId('param-grace-window-input')).toHaveValue(0);
        expect(screen.getByTestId('param-min-tasks-input')).toHaveValue(0);
        expect(screen.getByTestId('param-new-hire-input')).toHaveValue(0);
        expect(screen.getByTestId('param-exclude-on-hold')).toBeChecked();
        expect(screen.getByTestId('param-exclude-cancelled')).toBeChecked();
        expect(screen.getByTestId('param-exclude-customer')).toBeChecked();
        expect((screen.getByTestId('param-reporting-period-select') as HTMLSelectElement).value).toBe('Monthly');
        expect((screen.getByTestId('param-calendar-type-select') as HTMLSelectElement).value).toBe('Calendar');
        // Fiscal month is only editable for a fiscal calendar.
        expect(screen.getByTestId('param-fiscal-month-select')).toBeDisabled();
        fireEvent.change(screen.getByTestId('param-calendar-type-select'), { target: { value: 'Fiscal' } });
        expect(screen.getByTestId('param-fiscal-month-select')).not.toBeDisabled();

        fireEvent.change(screen.getByTestId('param-grace-window-input'), { target: { value: '-5' } });
        expect(screen.getByText(/grace window must be a whole number/i)).toBeInTheDocument();
        expect(screen.getByTestId('kpi-wizard-next-btn')).toBeDisabled();

        fireEvent.change(screen.getByTestId('param-grace-window-input'), { target: { value: '10' } });
        fireEvent.change(screen.getByTestId('param-min-tasks-input'), { target: { value: '8' } });
        expect(screen.getByTestId('kpi-wizard-next-btn')).not.toBeDisabled();
    });

    it('requires an explicit review & confirmation before saving, then submits the full payload', async () => {
        renderEditor();
        goToKpiStep('Dispatcher');

        fireEvent.change(screen.getByTestId('kpi-metric-select'), { target: { value: 'OTIF' } });
        fireEvent.change(screen.getByTestId('kpi-metric-select'), { target: { value: 'AVERAGE_HANDLING_TIME' } });
        fireEvent.click(screen.getByTestId('save-kpi-config-btn'));

        // Review modal is shown; nothing saved yet.
        expect(screen.getByTestId('kpi-review-modal')).toBeInTheDocument();
        expect(screen.getByTestId('review-items-table')).toHaveTextContent('OTIF');
        expect(handleSave).not.toHaveBeenCalled();

        fireEvent.click(screen.getByTestId('review-back-btn'));
        expect(screen.queryByTestId('kpi-review-modal')).not.toBeInTheDocument();
        expect(handleSave).not.toHaveBeenCalled();

        fireEvent.click(screen.getByTestId('bottom-save-btn'));
        fireEvent.click(screen.getByTestId('review-confirm-btn'));

        await waitFor(() => {
            expect(handleSave).toHaveBeenCalledTimes(1);
        });
        const saved = handleSave.mock.calls[0][0];
        expect(saved.targetRole).toBe('Dispatcher');
        expect(saved.departmentId).toBe('');
        expect(saved.items.map((i: any) => i.metricCode)).toEqual(['OTIF', 'AVERAGE_HANDLING_TIME']);
        expect(saved.items.reduce((a: number, i: any) => a + i.weight, 0)).toBe(100);
        expect(saved.onTimeGraceWindowMinutes).toBe(0);
        expect(saved.reportingPeriodType).toBe('Monthly');
    });

    it('edit mode saves as a new version: scope locked, version notice and before/after summary', () => {
        renderEditor({
            id: 'cfg-1',
            versionNumber: 2,
            title: 'Courier KPI',
            description: '',
            targetRole: 'Courier',
            departmentId: 'dept-1',
            effectiveStartDate: new Date().toISOString().split('T')[0],
            effectiveEndDate: '',
            isActive: true,
            overallGreenThreshold: 85,
            overallAmberThreshold: 70,
            overallRedThreshold: 60,
            ...DEFAULT_CALCULATION_PARAMETERS,
            items: [
                { ...STANDARD_METRIC_TEMPLATES[0], weight: 60 },
                { ...STANDARD_METRIC_TEMPLATES[1], weight: 40 }
            ]
        });

        expect(screen.getByTestId('versioning-notice')).toHaveTextContent('version 3');
        expect(screen.getByTestId('config-role-select')).toBeDisabled();
        expect(screen.getByTestId('config-department-select')).toBeDisabled();
        // Edit mode uses the same 3-step wizard as Create mode.
        expect(screen.getByRole('tablist', { name: /KPI configuration steps/i })).toBeInTheDocument();
        fireEvent.click(screen.getByTestId('kpi-wizard-next-btn'));
        expect(screen.getByTestId('calculation-parameters-panel')).toBeInTheDocument();
        fireEvent.change(screen.getByTestId('param-min-tasks-input'), { target: { value: '5' } });

        fireEvent.click(screen.getByTestId('kpi-wizard-next-btn'));
        expect(screen.getAllByTestId(/^kpi-item-row-/)).toHaveLength(2);
        fireEvent.change(screen.getByTestId('item-weight-input-0'), { target: { value: '70' } });
        fireEvent.change(screen.getByTestId('item-weight-input-1'), { target: { value: '30' } });
        fireEvent.click(screen.getByTestId('save-kpi-config-btn'));

        const changes = screen.getByTestId('review-changes');
        expect(changes).toHaveTextContent('Minimum task count');
        expect(changes).toHaveTextContent('KPI OTIF');
        expect(changes).toHaveTextContent('60%');
        expect(changes).toHaveTextContent('70%');
        expect(screen.getByTestId('review-confirm-btn')).toHaveTextContent('Version 3');
    });
});

describe('FormulaBuilderModal Component', () => {
    const handleApply = vi.fn();
    const handleClose = vi.fn();

    beforeEach(() => {
        vi.clearAllMocks();
        (api.get as any).mockResolvedValue({
            data: {
                isSuccess: true,
                data: mockVariables
            }
        });
    });

    it('renders modal with formula editor, variable chips, and operators', async () => {
        render(
            <FormulaBuilderModal
                isOpen={true}
                initialFormula="(completed_tasks / total_assigned_tasks) * 100"
                metricName="Custom Delivery Success"
                onApply={handleApply}
                onClose={handleClose}
            />
        );

        expect(screen.getByTestId('formula-builder-modal')).toBeInTheDocument();
        expect(screen.getByText(/Custom Formula Builder/i)).toBeInTheDocument();
        expect(screen.getByText('Custom Delivery Success')).toBeInTheDocument();

        const formulaInput = screen.getByTestId('formula-input') as HTMLTextAreaElement;
        expect(formulaInput.value).toBe('(completed_tasks / total_assigned_tasks) * 100');

        await waitFor(() => {
            expect(screen.getByTestId('var-chip-completed_tasks')).toBeInTheDocument();
            expect(screen.getByTestId('var-chip-total_assigned_tasks')).toBeInTheDocument();
        });

        expect(screen.getByTestId('operator-btn-+')).toBeInTheDocument();
        expect(screen.getByTestId('operator-btn-/')).toBeInTheDocument();
        expect(screen.getByTestId('test-formula-btn')).toBeInTheDocument();
        expect(screen.getByTestId('apply-formula-btn')).toBeInTheDocument();
    });

    it('filters variable chips using search input and category tabs', async () => {
        render(
            <FormulaBuilderModal
                isOpen={true}
                initialFormula=""
                onApply={handleApply}
                onClose={handleClose}
            />
        );

        await waitFor(() => {
            expect(screen.getByTestId('var-chip-completed_tasks')).toBeInTheDocument();
            expect(screen.getByTestId('var-chip-total_handling_hours')).toBeInTheDocument();
        });

        // Filter by category: Duration
        const durationTab = screen.getByTestId('category-tab-duration');
        fireEvent.click(durationTab);

        expect(screen.getByTestId('var-chip-total_handling_hours')).toBeInTheDocument();
        expect(screen.queryByTestId('var-chip-completed_tasks')).not.toBeInTheDocument();

        // Filter by category: All
        const allTab = screen.getByTestId('category-tab-all');
        fireEvent.click(allTab);

        // Filter by Search
        const searchInput = screen.getByTestId('variable-search-input');
        fireEvent.change(searchInput, { target: { value: 'otif' } });

        expect(screen.getByTestId('var-chip-otif_tasks')).toBeInTheDocument();
        expect(screen.queryByTestId('var-chip-completed_tasks')).not.toBeInTheDocument();
    });

    it('inserts variable chips and operators into the formula expression', async () => {
        render(
            <FormulaBuilderModal
                isOpen={true}
                initialFormula=""
                onApply={handleApply}
                onClose={handleClose}
            />
        );

        await waitFor(() => {
            expect(screen.getByTestId('var-chip-completed_tasks')).toBeInTheDocument();
        });

        const chip = screen.getByTestId('var-chip-completed_tasks');
        fireEvent.click(chip);

        const opDiv = screen.getByTestId('operator-btn-/');
        fireEvent.click(opDiv);

        const formulaInput = screen.getByTestId('formula-input') as HTMLTextAreaElement;
        expect(formulaInput.value).toContain('completed_tasks');
        expect(formulaInput.value).toContain('/');
    });

    it('inserts preset template formula when clicking quick templates', async () => {
        render(
            <FormulaBuilderModal
                isOpen={true}
                initialFormula=""
                onApply={handleApply}
                onClose={handleClose}
            />
        );

        const presetBtn = screen.getByTestId('preset-completion-rate');
        fireEvent.click(presetBtn);

        const formulaInput = screen.getByTestId('formula-input') as HTMLTextAreaElement;
        expect(formulaInput.value).toBe('(completed_tasks / total_assigned_tasks) * 100');
    });

    it('performs dry-run testing and displays calculated success result', async () => {
        (api.post as any).mockResolvedValue({
            data: {
                isSuccess: true,
                data: {
                    isValid: true,
                    result: 90.0,
                    variablesUsed: ['completed_tasks', 'total_assigned_tasks'],
                    resolvedVariables: {
                        completed_tasks: 45.0,
                        total_assigned_tasks: 50.0
                    }
                }
            }
        });

        render(
            <FormulaBuilderModal
                isOpen={true}
                initialFormula="(completed_tasks / total_assigned_tasks) * 100"
                onApply={handleApply}
                onClose={handleClose}
            />
        );

        const testBtn = screen.getByTestId('test-formula-btn');
        fireEvent.click(testBtn);

        await waitFor(() => {
            expect(api.post).toHaveBeenCalledWith('/api/kpi/formula/test', expect.objectContaining({
                formula: '(completed_tasks / total_assigned_tasks) * 100'
            }));
            expect(screen.getByTestId('test-result-banner')).toBeInTheDocument();
            expect(screen.getByText(/Formula is Valid!/i)).toBeInTheDocument();
            expect(screen.getByTestId('calculated-result-display')).toHaveTextContent('Result: 90');
        });
    });

    it('displays validation error banner when dry-run test fails', async () => {
        (api.post as any).mockResolvedValue({
            data: {
                isSuccess: true,
                data: {
                    isValid: false,
                    errorMessage: "Variable 'invalid_column' is not permitted.",
                    variablesUsed: ['invalid_column']
                }
            }
        });

        render(
            <FormulaBuilderModal
                isOpen={true}
                initialFormula="invalid_column * 2"
                onApply={handleApply}
                onClose={handleClose}
            />
        );

        const testBtn = screen.getByTestId('test-formula-btn');
        fireEvent.click(testBtn);

        await waitFor(() => {
            expect(screen.getByTestId('test-result-banner')).toBeInTheDocument();
            expect(screen.getByText(/Variable 'invalid_column' is not permitted/i)).toBeInTheDocument();
        });
    });

    it('applies validated formula and triggers onApply callback', () => {
        render(
            <FormulaBuilderModal
                isOpen={true}
                initialFormula="(otif_tasks / completed_tasks) * 100"
                onApply={handleApply}
                onClose={handleClose}
            />
        );

        const applyBtn = screen.getByTestId('apply-formula-btn');
        fireEvent.click(applyBtn);

        expect(handleApply).toHaveBeenCalledWith('(otif_tasks / completed_tasks) * 100');
        expect(handleClose).toHaveBeenCalledTimes(1);
    });
});

describe('KpiConfigurationEditor with Custom Formula Metrics', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        (api.get as any).mockResolvedValue({
            data: {
                isSuccess: true,
                data: mockVariables
            }
        });
    });

    it('adds custom formula metric and opens formula builder modal', async () => {
        const handleSave = vi.fn().mockResolvedValue(undefined);
        const handleCancel = vi.fn();

        render(
            <KpiConfigurationEditor
                departments={mockDepartments}
                onSave={handleSave}
                onCancel={handleCancel}
                isSaving={false}
            />
        );

        fireEvent.change(screen.getByTestId('config-title-input'), { target: { value: 'Custom Formula Config' } });
        fireEvent.change(screen.getByTestId('config-role-select'), { target: { value: 'Courier' } });
        fireEvent.click(screen.getByTestId('kpi-wizard-next-btn'));
        fireEvent.click(screen.getByTestId('kpi-wizard-next-btn'));

        const addCustomBtn = screen.getByTestId('add-custom-formula-metric-btn');
        fireEvent.click(addCustomBtn);

        // Modal should open immediately for the new custom metric
        await waitFor(() => {
            expect(screen.getByTestId('formula-builder-modal')).toBeInTheDocument();
        });

        // Set formula in modal and apply
        const presetBtn = screen.getByTestId('preset-completion-rate');
        fireEvent.click(presetBtn);

        const applyBtn = screen.getByTestId('apply-formula-btn');
        fireEvent.click(applyBtn);

        // Modal should close and row should show formula preview
        await waitFor(() => {
            expect(screen.queryByTestId('formula-builder-modal')).not.toBeInTheDocument();
            expect(screen.getByTestId('formula-preview-0')).toHaveTextContent('(completed_tasks / total_assigned_tasks) * 100');
        });
    });

    it('requires custom formula if custom metric is added', async () => {
        const handleSave = vi.fn().mockResolvedValue(undefined);
        const handleCancel = vi.fn();

        render(
            <KpiConfigurationEditor
                departments={mockDepartments}
                onSave={handleSave}
                onCancel={handleCancel}
                isSaving={false}
            />
        );

        fireEvent.change(screen.getByTestId('config-title-input'), { target: { value: 'Custom Formula Config' } });
        fireEvent.change(screen.getByTestId('config-role-select'), { target: { value: 'Courier' } });
        fireEvent.click(screen.getByTestId('kpi-wizard-next-btn'));
        fireEvent.click(screen.getByTestId('kpi-wizard-next-btn'));

        const addCustomBtn = screen.getByTestId('add-custom-formula-metric-btn');
        fireEvent.click(addCustomBtn);

        // Cancel modal without setting formula
        const cancelModalBtn = screen.getByTestId('cancel-formula-btn');
        fireEvent.click(cancelModalBtn);

        // Validation alert should appear
        expect(screen.getByTestId('validation-alert')).toBeInTheDocument();
        expect(screen.getByText(/requires a custom formula/i)).toBeInTheDocument();
        expect(screen.getByTestId('save-kpi-config-btn')).toBeDisabled();
    });
});

describe('FormulaBuilderModal guided builder & variable cache', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        (api.get as any).mockResolvedValue({ data: { isSuccess: true, data: mockVariables } });
    });

    it('builds a ratio (A ÷ B × 100) formula from approved task fields only', async () => {
        render(<FormulaBuilderModal isOpen={true} onApply={vi.fn()} onClose={vi.fn()} />);
        await waitFor(() => expect(api.get).toHaveBeenCalled());

        const numerator = screen.getByTestId('guided-numerator-select') as HTMLSelectElement;
        // Pre-computed rates are not offered as guided fields.
        expect(Array.from(numerator.options).map(o => o.value)).not.toContain('completion_rate');

        fireEvent.change(numerator, { target: { value: 'otif_tasks' } });
        fireEvent.change(screen.getByTestId('guided-denominator-select'), { target: { value: 'completed_tasks' } });
        fireEvent.click(screen.getByTestId('guided-build-btn'));

        expect(screen.getByTestId('formula-input')).toHaveValue('(otif_tasks / completed_tasks) * 100');
        // Sample-data inputs appear for the variables used.
        expect(screen.getByTestId('sample-value-otif_tasks')).toBeInTheDocument();
        expect(screen.getByTestId('sample-value-completed_tasks')).toBeInTheDocument();
    });

    it('builds an average (A ÷ B) formula and rejects identical fields', async () => {
        render(<FormulaBuilderModal isOpen={true} onApply={vi.fn()} onClose={vi.fn()} />);
        await waitFor(() => expect(api.get).toHaveBeenCalled());

        fireEvent.change(screen.getByTestId('guided-mode-select'), { target: { value: 'average' } });
        fireEvent.click(screen.getByTestId('guided-build-btn'));
        expect(screen.getByTestId('formula-input')).toHaveValue('total_handling_hours / completed_tasks');

        fireEvent.change(screen.getByTestId('guided-denominator-select'), { target: { value: 'total_handling_hours' } });
        fireEvent.click(screen.getByTestId('guided-build-btn'));
        expect(screen.getByTestId('formula-validation-error')).toBeInTheDocument();
    });

    it('fetches the allow-listed variables once and reuses them on reopen', async () => {
        const { unmount } = render(<FormulaBuilderModal isOpen={true} onApply={vi.fn()} onClose={vi.fn()} />);
        await waitFor(() => expect(api.get).toHaveBeenCalledTimes(1));
        unmount();

        render(<FormulaBuilderModal isOpen={true} onApply={vi.fn()} onClose={vi.fn()} />);
        await waitFor(() => expect(screen.getByTestId('formula-builder-modal')).toBeInTheDocument());
        expect(api.get).toHaveBeenCalledTimes(1);
    });
});
