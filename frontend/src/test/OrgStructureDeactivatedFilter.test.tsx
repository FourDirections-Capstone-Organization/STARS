import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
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

const departments = [
    { id: 'dept-1', name: 'Dispatch Team', isActive: true, createdAt: '2026-01-01', userCount: 1, positionCount: 1 },
    { id: 'dept-2', name: 'Archive Team', isActive: false, createdAt: '2026-01-01', userCount: 0, positionCount: 0 },
];

const positions = [
    { id: 'pos-1', name: 'Courier', departmentId: 'dept-1', departmentName: 'Dispatch Team', isActive: true, createdAt: '2026-01-01', userCount: 1 },
    { id: 'pos-2', name: 'Legacy Clerk', departmentId: 'dept-1', departmentName: 'Dispatch Team', isActive: false, createdAt: '2026-01-01', userCount: 0 },
    { id: 'pos-3', name: 'Archivist', departmentId: 'dept-2', departmentName: 'Archive Team', isActive: false, createdAt: '2026-01-01', userCount: 0 },
];

const employees = [
    {
        id: 'mgr-1', employeeNumber: 'MGR-001', firstName: 'Alice', lastName: 'Manager', email: 'alice@test.local',
        role: 'Manager', departmentId: 'dept-1', departmentName: 'Dispatch Team', jobPositionId: 'pos-1',
        jobPositionName: 'Courier', isActive: true, isDeactivated: false,
    },
];

// Shape returned by the API: ApiResponse<PagedResult<T>>.
const paged = (items: unknown[]) => ({ data: { isSuccess: true, data: { items, totalCount: items.length } } });

const getUrls = () => (api.get as any).mock.calls.map((c: unknown[]) => String(c[0])) as string[];

// Value of the KPI card whose label matches exactly (labels such as "Departments" also appear as sub-tabs).
const kpiValue = (label: string) => {
    const labelEl = screen.getAllByText(label).find(el => el.classList.contains('kpi-label'));
    return labelEl?.closest('.kpi')?.querySelector('.kpi-val')?.textContent?.trim() ?? '';
};

const renderTab = (props: React.ComponentProps<typeof OrgStructureTab> = {}) =>
    render(
        <ToastProvider>
            <OrgStructureTab {...props} />
        </ToastProvider>
    );

const openSubTab = async (label: string) => {
    fireEvent.click(await screen.findByRole('button', { name: label }));
};

describe('OrgStructureTab deactivated filters and reactivation', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        window.history.pushState({}, '', '/');
        (api.get as any).mockImplementation((url: string) => {
            if (url.startsWith('/api/Department')) return Promise.resolve(paged(departments));
            if (url.startsWith('/api/job-positions')) return Promise.resolve(paged(positions));
            if (url.startsWith('/api/user')) return Promise.resolve({ data: employees });
            if (url.startsWith('/api/Team')) return Promise.resolve({ data: { data: { items: [] } } });
            return Promise.resolve({ data: [] });
        });
        (api.patch as any).mockResolvedValue({ data: { isSuccess: true } });
    });

    it('Manager view requests inactive departments and positions with pageSize=100', async () => {
        renderTab();
        await openSubTab('Departments');

        const urls = getUrls();
        expect(urls).toContain('/api/Department?pageNumber=1&pageSize=100&includeInactive=true');
        expect(urls).toContain('/api/job-positions?pageNumber=1&pageSize=100&includeInactive=true');
    });

    it('Coordinator org chart stays active-only', async () => {
        renderTab({ coordinatorScope: { allowedDepartmentIds: ['dept-1'] } });
        await screen.findByText('Total Positions');

        const urls = getUrls();
        expect(urls).toContain('/api/Department?pageNumber=1&pageSize=100');
        expect(urls).toContain('/api/job-positions?pageNumber=1&pageSize=100');
        expect(urls.some(u => u.includes('includeInactive'))).toBe(false);
    });

    it('Org Chart Total Positions counts only active positions', async () => {
        renderTab();
        await screen.findByText('Total Positions');
        expect(kpiValue('Total Positions')).toBe('1');
    });

    it('Job Positions tab defaults to active positions and toggles to deactivated only', async () => {
        renderTab();
        await openSubTab('Job Positions');

        expect(await screen.findByText('Courier')).toBeInTheDocument();
        expect(screen.queryByText('Legacy Clerk')).not.toBeInTheDocument();
        expect(screen.queryByText('Archivist')).not.toBeInTheDocument();

        expect(kpiValue('Total Positions')).toBe('3');
        expect(kpiValue('Active')).toBe('1');
        expect(kpiValue('Inactive')).toBe('2');
        expect(kpiValue('Departments')).toBe('1');

        const toggle = screen.getByTestId('positions-show-deactivated-btn');
        expect(toggle).toHaveTextContent('Show Deactivated (2)');
        expect(toggle).toHaveAttribute('aria-pressed', 'false');

        fireEvent.click(toggle);

        expect(await screen.findByText('Legacy Clerk')).toBeInTheDocument();
        expect(screen.getByText('Archivist')).toBeInTheDocument();
        expect(screen.queryByText('Courier')).not.toBeInTheDocument();
        expect(toggle).toHaveTextContent('Show Active (1)');
        expect(toggle).toHaveAttribute('aria-pressed', 'true');

        fireEvent.click(toggle);
        expect(await screen.findByText('Courier')).toBeInTheDocument();
        expect(screen.queryByText('Legacy Clerk')).not.toBeInTheDocument();
    });

    it('deactivated position rows offer Reactivate instead of Edit/Deactivate', async () => {
        renderTab();
        await openSubTab('Job Positions');
        fireEvent.click(await screen.findByTestId('positions-show-deactivated-btn'));

        const row = (await screen.findByText('Legacy Clerk')).closest('tr')!;
        fireEvent.click(within(row).getByLabelText('Actions'));

        expect(await screen.findByRole('button', { name: /Reactivate/ })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^Edit$/ })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^Deactivate$/ })).not.toBeInTheDocument();
    });

    it('Departments tab Inactive filter lists deactivated departments with a Reactivate action', async () => {
        renderTab();
        await openSubTab('Departments');

        const filter = await screen.findByTestId('departments-status-filter');
        expect(filter).toHaveTextContent('Deactivated (1)');
        fireEvent.change(filter, { target: { value: 'inactive' } });

        expect(await screen.findByRole('heading', { name: 'Archive Team' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Dispatch Team' })).not.toBeInTheDocument();
        expect(screen.getByTestId('department-reactivate-btn')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Edit/ })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Assign/ })).not.toBeInTheDocument();
        expect(screen.queryByTitle('Deactivate department')).not.toBeInTheDocument();
    });

    it('reactivating a department calls PATCH and refreshes only the department list', async () => {
        renderTab();
        await openSubTab('Departments');
        fireEvent.change(await screen.findByTestId('departments-status-filter'), { target: { value: 'inactive' } });
        fireEvent.click(await screen.findByTestId('department-reactivate-btn'));

        const dialog = await screen.findByRole('dialog');
        (api.get as any).mockClear();
        fireEvent.click(within(dialog).getByRole('button', { name: 'Reactivate' }));

        await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/api/Department/dept-2/activate'));
        await waitFor(() => expect(getUrls()).toEqual(['/api/Department?pageNumber=1&pageSize=100&includeInactive=true']));
        expect(await screen.findByText('Department reactivated.')).toBeInTheDocument();
    });

    it('reactivating a position calls PATCH and refreshes only the position list', async () => {
        renderTab();
        await openSubTab('Job Positions');
        fireEvent.click(await screen.findByTestId('positions-show-deactivated-btn'));
        fireEvent.click(within((await screen.findByText('Legacy Clerk')).closest('tr')!).getByLabelText('Actions'));
        fireEvent.click(await screen.findByRole('button', { name: /Reactivate/ }));

        const dialog = await screen.findByRole('dialog');
        (api.get as any).mockClear();
        fireEvent.click(within(dialog).getByRole('button', { name: 'Reactivate' }));

        await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/api/job-positions/pos-2/activate'));
        await waitFor(() => expect(getUrls()).toEqual(['/api/job-positions?pageNumber=1&pageSize=100&includeInactive=true']));
        const urls = getUrls();
        expect(urls.some(u => u.startsWith('/api/user') || u.startsWith('/api/Team'))).toBe(false);
    });

    it('surfaces the backend error when the parent department is inactive', async () => {
        const message = 'Cannot activate job position because its parent department is inactive. Activate the department first.';
        (api.patch as any).mockRejectedValue({ response: { status: 400, data: { isSuccess: false, message } } });

        renderTab();
        await openSubTab('Job Positions');
        fireEvent.click(await screen.findByTestId('positions-show-deactivated-btn'));
        fireEvent.click(within((await screen.findByText('Archivist')).closest('tr')!).getByLabelText('Actions'));
        fireEvent.click(await screen.findByRole('button', { name: /Reactivate/ }));

        const dialog = await screen.findByRole('dialog');
        (api.get as any).mockClear();
        fireEvent.click(within(dialog).getByRole('button', { name: 'Reactivate' }));

        expect(await screen.findByText(message)).toBeInTheDocument();
        expect(api.patch).toHaveBeenCalledWith('/api/job-positions/pos-3/activate');
        // Failed reactivation: no refresh, and the position stays in the deactivated list.
        expect(getUrls()).toEqual([]);
        expect(screen.getByText('Archivist')).toBeInTheDocument();
    });
});

describe('OrgStructureTab confirmation modal in-flight guard', () => {
    // A PATCH that stays pending until the test resolves it.
    const deferPatch = () => {
        let resolve!: (value: unknown) => void;
        (api.patch as any).mockImplementation(() => new Promise(r => { resolve = r; }));
        return () => resolve({ data: { isSuccess: true } });
    };

    beforeEach(() => {
        vi.clearAllMocks();
        window.history.pushState({}, '', '/');
        (api.get as any).mockImplementation((url: string) => {
            if (url.startsWith('/api/Department')) return Promise.resolve(paged(departments));
            if (url.startsWith('/api/job-positions')) return Promise.resolve(paged(positions));
            if (url.startsWith('/api/user')) return Promise.resolve({ data: employees });
            if (url.startsWith('/api/Team')) return Promise.resolve({ data: { data: { items: [] } } });
            return Promise.resolve({ data: [] });
        });
    });

    it('department Reactivate shows a loading state and sends one PATCH despite repeated clicks', async () => {
        const resolvePatch = deferPatch();
        renderTab();
        await openSubTab('Departments');
        fireEvent.change(await screen.findByTestId('departments-status-filter'), { target: { value: 'inactive' } });
        fireEvent.click(await screen.findByTestId('department-reactivate-btn'));

        const dialog = await screen.findByRole('dialog');
        const confirmBtn = within(dialog).getByRole('button', { name: 'Reactivate' });

        // Two clicks in the same tick, before React re-renders the disabled button.
        act(() => {
            confirmBtn.click();
            confirmBtn.click();
        });

        const processing = await within(dialog).findByRole('button', { name: /Processing/ });
        expect(processing).toBeDisabled();
        expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled();

        // Further clicks, Enter and Escape while the request is in flight change nothing.
        fireEvent.click(processing);
        fireEvent.keyDown(document, { key: 'Enter' });
        fireEvent.keyDown(document, { key: 'Escape' });
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        expect(api.patch).toHaveBeenCalledTimes(1);
        expect(api.patch).toHaveBeenCalledWith('/api/Department/dept-2/activate');

        await act(async () => { resolvePatch(); });

        expect(await screen.findByText('Department reactivated.')).toBeInTheDocument();
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(api.patch).toHaveBeenCalledTimes(1);
    });

    it('position Reactivate shows a loading state and sends one PATCH despite repeated clicks', async () => {
        const resolvePatch = deferPatch();
        renderTab();
        await openSubTab('Job Positions');
        fireEvent.click(await screen.findByTestId('positions-show-deactivated-btn'));
        fireEvent.click(within((await screen.findByText('Legacy Clerk')).closest('tr')!).getByLabelText('Actions'));
        fireEvent.click(await screen.findByRole('button', { name: /Reactivate/ }));

        const dialog = await screen.findByRole('dialog');
        const confirmBtn = within(dialog).getByRole('button', { name: 'Reactivate' });
        act(() => {
            confirmBtn.click();
            confirmBtn.click();
        });

        expect(await within(dialog).findByRole('button', { name: /Processing/ })).toBeDisabled();
        fireEvent.keyDown(document, { key: 'Escape' });
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        expect(api.patch).toHaveBeenCalledTimes(1);

        await act(async () => { resolvePatch(); });

        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(api.patch).toHaveBeenCalledTimes(1);
        expect(api.patch).toHaveBeenCalledWith('/api/job-positions/pos-2/activate');
    });

    it('modal returns to its normal state after a failed reactivation', async () => {
        (api.patch as any).mockRejectedValue({ response: { status: 400, data: { message: 'Department is already active' } } });
        renderTab();
        await openSubTab('Departments');
        fireEvent.change(await screen.findByTestId('departments-status-filter'), { target: { value: 'inactive' } });
        fireEvent.click(await screen.findByTestId('department-reactivate-btn'));
        fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Reactivate' }));

        expect(await screen.findByText('Department is already active')).toBeInTheDocument();
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

        // Opening it again shows an enabled confirm button, not a stuck loading state.
        fireEvent.click(screen.getByTestId('department-reactivate-btn'));
        const dialog = await screen.findByRole('dialog');
        expect(within(dialog).getByRole('button', { name: 'Reactivate' })).toBeEnabled();
        expect(within(dialog).queryByRole('button', { name: /Processing/ })).not.toBeInTheDocument();
    });
});
