import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { filterHierarchyDepartments } from '../components/SystemAccessConfigCard/SystemAccessConfigCard';
import { KpiScopeControls } from '../Pages/OpAdmin_Dashboard/KpiDrillDown/KpiScopeControls';

const allDepartmentsFromBackend = [
    { id: 'd-coord', name: 'Coordinating Department' },
    { id: 'd-cs', name: 'Coordinator & Customer Service Team' },
    { id: 'd-disp', name: 'Dispatch Team' },
    { id: 'd-enc', name: 'Encoding Department' },
    { id: 'd-fwd', name: 'Forwarding Team' },
];

describe('Reports department dropdown filtering', () => {
    it('filterHierarchyDepartments keeps only Coordinating Department and Encoding Department', () => {
        const result = filterHierarchyDepartments(allDepartmentsFromBackend);
        expect(result.map(d => d.name)).toEqual([
            'Coordinating Department',
            'Encoding Department',
        ]);
    });

    it('KpiScopeControls department dropdown excludes unused legacy departments', () => {
        render(
            <KpiScopeControls
                breadcrumbs={[{ level: 'Company', name: 'All Departments' }]}
                onBreadcrumbClick={vi.fn()}
                filters={{
                    dateFrom: '2026-12-01',
                    dateTo: '2026-12-11',
                    departmentId: '',
                    teamId: '',
                    employeeId: '',
                    configId: '',
                    selectedRole: '',
                }}
                onFilterChange={vi.fn()}
                departments={allDepartmentsFromBackend}
                onDepartmentSelect={vi.fn()}
                onRefresh={vi.fn()}
            />
        );

        const deptSelect = screen.getByLabelText('Filter by department') as HTMLSelectElement;
        const optionLabels = Array.from(deptSelect.options).map(o => o.text);

        expect(optionLabels).toEqual([
            'All Departments (Company)',
            'Coordinating Department',
            'Encoding Department',
        ]);
        expect(optionLabels).not.toContain('Coordinator & Customer Service Team');
        expect(optionLabels).not.toContain('Dispatch Team');
        expect(optionLabels).not.toContain('Forwarding Team');
    });
});
