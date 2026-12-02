import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import EmployeeDetailPanel from '../Pages/SystemAdmin_Dashboard/EmployeeDetailPanel/EmployeeDetailPanel';
import api from '../api';

vi.mock('../api', () => ({
    default: {
        get: vi.fn(),
        post: vi.fn(),
        put: vi.fn(),
        patch: vi.fn(),
        delete: vi.fn(),
    },
}));

vi.mock('../components/Toast/Toast', () => ({
    useToast: () => ({
        success: vi.fn(),
        error: vi.fn(),
        info: vi.fn(),
        warning: vi.fn(),
    }),
}));

describe('Phase 4: Account Deactivation vs Archive & Call Optimizations', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        (api.get as any).mockImplementation((url: string) => {
            if (url === '/api/audit-logs') {
                return Promise.resolve({ data: { isSuccess: true, data: { items: [] } } });
            }
            if (url.includes('/recommendations')) {
                return Promise.resolve({ data: { isSuccess: true, data: { items: [], totalCount: 0 } } });
            }
            return Promise.resolve({ data: { isSuccess: true, data: {} } });
        });
    });

    it('FE-OPT-4: skips redundant GET /api/User/employee-number/ lookups when employee.id is already populated', async () => {
        const employee = {
            id: 'guid-1234-5678',
            employeeNumber: 'EMP-0099',
            employeeName: 'Jane Doe',
            firstName: 'Jane',
            lastName: 'Doe',
            email: 'jane@example.com',
            role: 0,
            accountStatus: 'Active',
            isActive: true,
            isDeactivated: false,
            isArchived: false,
            allowedSystems: 'STARS',
            targetSystems: ['STARS'],
        };

        render(
            <MemoryRouter>
                <EmployeeDetailPanel
                    employee={employee as any}
                    onClose={vi.fn()}
                    onEmployeeUpdated={vi.fn()}
                />
            </MemoryRouter>
        );

        await waitFor(() => {
            expect(api.get).toHaveBeenCalledWith('/api/audit-logs', expect.objectContaining({ userId: 'guid-1234-5678' }));
            expect(api.get).toHaveBeenCalledWith('/api/users/guid-1234-5678/recommendations', expect.any(Object));
        });

        const empNumCalls = (api.get as any).mock.calls.filter(
            (call: any[]) => typeof call[0] === 'string' && call[0].includes('/api/User/employee-number/')
        );
        expect(empNumCalls).toHaveLength(0);
    });

    it('FE-OPT-3: keeps deactivated employee accessible with Activate Account and Edit Employee buttons', () => {
        const deactivatedEmployee = {
            id: 'guid-deact-1',
            employeeNumber: 'EMP-0100',
            employeeName: 'John Deactivated',
            firstName: 'John',
            lastName: 'Deactivated',
            email: 'john.deact@example.com',
            role: 0,
            accountStatus: 'Deactivated',
            isActive: false,
            isDeactivated: true,
            isArchived: false,
            allowedSystems: 'STARS',
            targetSystems: ['STARS'],
        };

        render(
            <MemoryRouter>
                <EmployeeDetailPanel
                    employee={deactivatedEmployee as any}
                    onClose={vi.fn()}
                    onEmployeeUpdated={vi.fn()}
                />
            </MemoryRouter>
        );

        expect(screen.getByText(/Activate Account/i)).toBeInTheDocument();
        expect(screen.getByText(/Edit Employee/i)).toBeInTheDocument();
    });
});
