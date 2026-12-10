import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import OrgStructureTab from '../Pages/SystemAdmin_Dashboard/OrgStructureTab/OrgStructureTab';
import api from '../api';
import { ToastProvider } from '../components/Toast/Toast';

vi.mock('recharts', async () => {
    const actual: any = await vi.importActual('recharts');
    return {
        ...actual,
        ResponsiveContainer: ({ children }: any) => (
            <div className="recharts-responsive-container" style={{ width: '100%', height: 230 }}>{children}</div>
        ),
    };
});

vi.mock('../api', () => ({
    default: {
        get: vi.fn(),
        post: vi.fn(),
        put: vi.fn(),
        patch: vi.fn(),
        delete: vi.fn(),
    },
}));

const dept = (id: string, name: string) => ({ id, name, isActive: true, createdAt: '2026-01-01', userCount: 0, positionCount: 0 });

const departments = [
    dept('dept-coord', 'Coordinator & Customer Service Team'),
    dept('dept-dispatch', 'Dispatch Team'),
    dept('dept-forwarding', 'Forwarding Team'),
    dept('dept-dms', 'Team DMS'),
];

const employee = (n: number, deptId: string, deptName: string, overrides: Record<string, unknown> = {}) => ({
    id: `user-${n}`, employeeNumber: `EMP-${String(n).padStart(3, '0')}`, firstName: 'Staff', lastName: `Member${n}`,
    email: `staff${n}@test.local`, role: 'Employee', departmentId: deptId, departmentName: deptName,
    isActive: true, isDeactivated: false, ...overrides,
});

// 120 users: the Encoder (#0028) sits on page 2, past the old 10-row default.
const allEmployees = Array.from({ length: 120 }, (_, i) => {
    const n = i + 1;
    if (n === 105) {
        return employee(n, 'dept-forwarding', 'Forwarding Team', {
            employeeNumber: '0028', firstName: 'Erin', lastName: 'Encoder', role: 'Encoder',
        });
    }
    return n % 2 === 0
        ? employee(n, 'dept-dispatch', 'Dispatch Team')
        : employee(n, 'dept-forwarding', 'Forwarding Team');
});

// ApiResponse<PaginatedResponse<T>>
const paged = (items: unknown[], extra: Record<string, unknown> = {}) =>
    ({ data: { isSuccess: true, data: { items, totalCount: items.length, ...extra } } });

const mockApi = (users: typeof allEmployees, pageSize = 100) => {
    const totalPages = Math.max(1, Math.ceil(users.length / pageSize));
    (api.get as any).mockImplementation((url: string) => {
        if (url.startsWith('/api/Department')) return Promise.resolve(paged(departments));
        if (url.startsWith('/api/job-positions')) return Promise.resolve(paged([]));
        if (url.startsWith('/api/user')) {
            const page = Number(new URL(url, 'http://x').searchParams.get('pageNumber') ?? '1');
            const items = users.slice((page - 1) * pageSize, page * pageSize);
            return Promise.resolve(paged(items, { totalCount: users.length, pageNumber: page, pageSize, totalPages }));
        }
        if (url.startsWith('/api/Team')) return Promise.resolve({ data: { data: { items: [] } } });
        return Promise.resolve({ data: [] });
    });
};

const userUrls = () =>
    (api.get as any).mock.calls.map((c: unknown[]) => String(c[0])).filter((u: string) => u.startsWith('/api/user')) as string[];

const renderTab = () =>
    render(
        <ToastProvider>
            <OrgStructureTab />
        </ToastProvider>
    );

const openAssignFor = async (deptName: string) => {
    fireEvent.click(await screen.findByRole('button', { name: 'Departments' }));
    const deptBtn = (await screen.findAllByText(deptName))
        .map(el => el.closest('.org-tree-dept-btn'))
        .find(Boolean) as HTMLElement;
    fireEvent.click(deptBtn);
    fireEvent.click(await screen.findByRole('button', { name: /Assign$/ }));
    await screen.findByText('Department Assignment Form');
};

const modalList = () => document.querySelector('.employee-select-list') as HTMLElement;
const search = (q: string) =>
    fireEvent.change(screen.getByPlaceholderText('Search by Employee ID, Name, or Email...'), { target: { value: q } });
const departmentSelectLabel = () =>
    screen.getByText('Department', { exact: false, selector: 'label span' })
        .closest('.h-field')!
        .querySelector('.searchable-select-label')!.textContent;

describe('OrgStructureTab employee loading, context-aware assignment and Transfers copy', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        window.history.pushState({}, '', '/');
        (api.post as any).mockResolvedValue({ data: { isSuccess: true } });
    });

    it('loads every user page in parallel and finds Encoder 0028 beyond the first 10 rows (EC-11)', async () => {
        mockApi(allEmployees);
        renderTab();
        await openAssignFor('Dispatch Team');

        expect(userUrls().sort()).toEqual([
            '/api/user?pageNumber=1&pageSize=100',
            '/api/user?pageNumber=2&pageSize=100',
        ]);

        search('0028');
        expect(within(modalList()).getByText('Erin Encoder')).toBeInTheDocument();
        expect(within(modalList()).getAllByText(/^ID: #/)).toHaveLength(1);
    });

    it('issues a single /api/user request when all users fit on one page', async () => {
        mockApi(allEmployees.slice(0, 35));
        renderTab();
        await openAssignFor('Dispatch Team');
        expect(userUrls()).toEqual(['/api/user?pageNumber=1&pageSize=100']);
    });

    it('keeps the department Assign was clicked on when picking an employee from another department (EC-12)', async () => {
        mockApi(allEmployees);
        renderTab();
        await openAssignFor('Dispatch Team');

        expect(screen.getByTestId('assign-context-banner')).toHaveTextContent('Assigning to: Dispatch Team');

        // Employees already in Dispatch Team are badged.
        search('EMP-002');
        expect(within(modalList()).getByText('Already in Dispatch Team')).toBeInTheDocument();

        // Pick the Encoder, who is in Forwarding Team.
        search('0028');
        fireEvent.click(within(modalList()).getByText('Erin Encoder'));

        expect(screen.getByTestId('assign-current-dept')).toHaveTextContent('Current: Forwarding Team');
        expect(departmentSelectLabel()).toContain('Dispatch Team');
        expect(departmentSelectLabel()).not.toContain('Forwarding Team');

        fireEvent.click(screen.getByRole('button', { name: /Assign to Department/ }));
        fireEvent.click(await screen.findByRole('button', { name: 'Confirm Assignment' }));

        await waitFor(() => expect(api.post).toHaveBeenCalledWith('/api/Department/assign', {
            employeeId: 'user-105',
            departmentId: 'dept-dispatch',
            jobPositionId: null,
        }));
    });

    it('pre-selects a custom department and assigns to it (EC-13)', async () => {
        mockApi(allEmployees.slice(0, 20));
        renderTab();
        await openAssignFor('Team DMS');

        expect(screen.getByTestId('assign-context-banner')).toHaveTextContent('Assigning to: Team DMS');
        search('EMP-003');
        fireEvent.click(within(modalList()).getByText('Staff Member3'));
        expect(departmentSelectLabel()).toContain('Team DMS');

        fireEvent.click(screen.getByRole('button', { name: /Assign to Department/ }));
        fireEvent.click(await screen.findByRole('button', { name: 'Confirm Assignment' }));

        await waitFor(() => expect(api.post).toHaveBeenCalledWith('/api/Department/assign', expect.objectContaining({
            employeeId: 'user-3',
            departmentId: 'dept-dms',
        })));
    });

    it('drops the hardcoded "3 client departments" copy from the assignment modal', async () => {
        mockApi(allEmployees.slice(0, 20));
        renderTab();
        await openAssignFor('Dispatch Team');

        expect(screen.getByText('Assign an employee account to a department.')).toBeInTheDocument();
        expect(screen.getByText('Select Employee')).toBeInTheDocument();
        expect(screen.queryByText('Employee ID (Search Field - Must exist in database)')).not.toBeInTheDocument();

        fireEvent.click(within(modalList()).getAllByText(/^Staff Member/)[0]);
        expect(screen.queryByText(/Required: 3 Client Departments/)).not.toBeInTheDocument();
        expect(screen.queryByText(/Select one of 3 client departments/)).not.toBeInTheDocument();
        expect(screen.queryByText(/three/i)).not.toBeInTheDocument();
    });

    it('describes the Transfers banner as the default departments', async () => {
        mockApi(allEmployees.slice(0, 20));
        renderTab();
        fireEvent.click(await screen.findByRole('button', { name: 'Transfers' }));

        expect(await screen.findByText('Default Department Structure')).toBeInTheDocument();
        expect(screen.getByText(/These are the default system departments\. Custom departments created in Organizational Structure are also supported/)).toBeInTheDocument();
        expect(screen.queryByText('Client Department Structure')).not.toBeInTheDocument();
        expect(screen.queryByText(/exactly one of the three defined departments/)).not.toBeInTheDocument();
        expect(screen.queryByText(/Required: 3 Client Departments/)).not.toBeInTheDocument();
    });
});
