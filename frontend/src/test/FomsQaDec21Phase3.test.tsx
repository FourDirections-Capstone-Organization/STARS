import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import TaskView, { TaskViewTask } from '../components/TaskView/TaskView';
import FomsEndorsementPanel from '../components/FomsFinancialMetrics/FomsEndorsementPanel';
import FomsGraphRoutingPanel from '../components/FomsFinancialMetrics/FomsGraphRoutingPanel';
import api from '../api';

vi.mock('recharts', async () => {
    const actual: any = await vi.importActual('recharts');
    return {
        ...actual,
        ResponsiveContainer: ({ children }: any) => <div className="recharts-responsive-container">{children}</div>,
    };
});

vi.mock('../api', () => ({
    default: {
        get: vi.fn(),
        post: vi.fn(),
        put: vi.fn(),
        patch: vi.fn(() => Promise.resolve({ data: { isSuccess: true } })),
        upload: vi.fn(),
    },
}));

const mockToastSuccess = vi.fn();
const mockToastError = vi.fn();
vi.mock('../components/Toast/Toast', () => ({
    useToast: () => ({ success: mockToastSuccess, error: mockToastError, info: vi.fn() }),
}));

const TASK_A = 'aaaaaaaa-0000-4000-8000-000000000001';
const TASK_B = 'bbbbbbbb-0000-4000-8000-000000000002';

const endorsement = (overrides: Record<string, unknown>) => ({
    id: `live-endorse-${overrides.taskId}`,
    taskNumber: 'TK-1',
    clientName: 'Horizon Retail Holdings Inc.',
    invoiceAmount: 89500,
    endorsementStatus: 'PendingEndorsement',
    fomsSyncStatus: 'Synced',
    assignedCoordinatorName: 'Jane Coordinator',
    taskStatus: 'NotStarted',
    ...overrides,
});

const mockEndorsements = (items: unknown[]) =>
    (api.get as any).mockImplementation((url: string) =>
        url.includes('/api/foms-integration/endorsements')
            ? Promise.resolve({ data: { isSuccess: true, data: items } })
            : Promise.resolve({ data: { isSuccess: true, data: [] } }));

describe('QA Dec 21 Phase 3 — STARS frontend (Defects #97, #102)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
        (api.get as any).mockResolvedValue({ data: { isSuccess: true, data: [] } });
        (api.post as any).mockResolvedValue({ data: { isSuccess: true } });
        (api.put as any).mockResolvedValue({ data: { isSuccess: true, data: {} } });
    });

    describe('Defect #97 — endorsement state integrity', () => {
        it('splits Pending vs Active from backend state only, ignoring a stale localStorage list', async () => {
            localStorage.setItem('stars_created_endorsements', JSON.stringify(['INV-STAGED-1', `live-endorse-${TASK_A}`, TASK_A]));
            mockEndorsements([
                endorsement({ taskId: TASK_A, invoiceNumber: 'INV-STAGED-1', isStarsTaskCreated: false }),
                endorsement({ taskId: TASK_B, invoiceNumber: 'INV-LINKED-2', isStarsTaskCreated: true }),
            ]);

            render(<FomsEndorsementPanel />);

            expect(await screen.findByText('INV-STAGED-1')).toBeInTheDocument();
            expect(screen.queryByText('INV-LINKED-2')).not.toBeInTheDocument();

            fireEvent.click(screen.getByRole('button', { name: /active endorsement tasks/i }));
            expect(await screen.findByText('INV-LINKED-2')).toBeInTheDocument();
            expect(screen.queryByText('INV-STAGED-1')).not.toBeInTheDocument();
        });

        it('keeps the sign-off modal open and the item unchanged when saving the signed copy fails', async () => {
            mockEndorsements([
                endorsement({ taskId: TASK_A, invoiceNumber: 'INV-SIGN-1', isStarsTaskCreated: true, taskStatus: 'InProgress' }),
            ]);
            (api.put as any).mockRejectedValue({ response: { data: { message: 'Endorsement details not found for task' } } });

            render(<FomsEndorsementPanel initialSubTab="active" />);
            await screen.findByText('INV-SIGN-1');

            fireEvent.click(screen.getByRole('button', { name: /actions/i }));
            fireEvent.click(screen.getByRole('button', { name: /record sign-off/i }));
            fireEvent.click(screen.getByRole('button', { name: /confirm endorsement & sync to foms/i }));

            await waitFor(() => expect(mockToastError).toHaveBeenCalledWith('Endorsement details not found for task'));
            expect(mockToastSuccess).not.toHaveBeenCalled();
            expect(screen.getByText(/Record Client Receiving Endorsement/i)).toBeInTheDocument();
            expect(screen.getAllByText('Pending Client Sign-off').length).toBeGreaterThanOrEqual(1);
            expect(screen.queryByText('Endorsed & Signed')).not.toBeInTheDocument();
        });

        it('applies the saved backend state after a successful sign-off instead of assuming Synced', async () => {
            mockEndorsements([
                endorsement({ taskId: TASK_A, invoiceNumber: 'INV-SIGN-2', isStarsTaskCreated: true, taskStatus: 'InProgress', fomsSyncStatus: 'Pending' }),
            ]);
            (api.put as any).mockResolvedValue({
                data: { isSuccess: true, data: { endorsementStatus: 'PendingReview', fomsSyncStatus: 'Pending', actualReceivedDate: '2026-12-20T00:00:00Z' } },
            });

            render(<FomsEndorsementPanel initialSubTab="active" />);
            await screen.findByText('INV-SIGN-2');

            fireEvent.click(screen.getByRole('button', { name: /actions/i }));
            fireEvent.click(screen.getByRole('button', { name: /record sign-off/i }));
            fireEvent.click(screen.getByRole('button', { name: /confirm endorsement & sync to foms/i }));

            await waitFor(() => expect(mockToastSuccess).toHaveBeenCalledWith(expect.stringContaining('Signed copy recorded!')));
            expect(screen.queryByText(/Record Client Receiving Endorsement/i)).not.toBeInTheDocument();
            expect(screen.getByText('Endorsed & Signed')).toBeInTheDocument();
        });

        it('marks only the endorsements whose resend succeeded as Synced on Retry All', async () => {
            mockEndorsements([
                endorsement({ taskId: TASK_A, invoiceNumber: 'INV-FAIL-A', isStarsTaskCreated: true, taskStatus: 'Completed', endorsementStatus: 'Completed', fomsSyncStatus: 'Failed' }),
                endorsement({ taskId: TASK_B, invoiceNumber: 'INV-FAIL-B', isStarsTaskCreated: true, taskStatus: 'Completed', endorsementStatus: 'Completed', fomsSyncStatus: 'Failed' }),
            ]);
            (api.post as any).mockImplementation((url: string) =>
                url.includes(TASK_A)
                    ? Promise.resolve({ data: { isSuccess: true } })
                    : Promise.reject({ response: { status: 400, data: { message: 'FOMS gateway timeout' } } }));

            render(<FomsEndorsementPanel initialSubTab="completed" />);
            await screen.findByText('INV-FAIL-A');
            expect(screen.getAllByTestId('foms-sync-failed-badge')).toHaveLength(2);

            fireEvent.click(screen.getByTestId('retry-sync-to-foms-bulk-btn'));

            await waitFor(() => expect(mockToastError).toHaveBeenCalledWith(expect.stringContaining('1 of 2')));
            expect(mockToastError).toHaveBeenCalledWith(expect.stringContaining('1 still failed'));
            expect(mockToastSuccess).not.toHaveBeenCalled();
            expect(screen.getAllByTestId('foms-sync-failed-badge')).toHaveLength(1);
            expect(screen.getByTestId('retry-sync-to-foms-btn-INV-FAIL-B')).toBeInTheDocument();
            expect(screen.queryByTestId('retry-sync-to-foms-btn-INV-FAIL-A')).not.toBeInTheDocument();
        });

        it('reports success when every failed endorsement resends', async () => {
            mockEndorsements([
                endorsement({ taskId: TASK_A, invoiceNumber: 'INV-FAIL-A', isStarsTaskCreated: true, taskStatus: 'Completed', endorsementStatus: 'Completed', fomsSyncStatus: 'Failed' }),
            ]);

            render(<FomsEndorsementPanel initialSubTab="completed" />);
            await screen.findByText('INV-FAIL-A');
            fireEvent.click(screen.getByTestId('retry-sync-to-foms-bulk-btn'));

            await waitFor(() => expect(mockToastSuccess).toHaveBeenCalledWith(expect.stringContaining('1 of 1')));
            expect(screen.queryByTestId('foms-sync-failed-badge')).not.toBeInTheDocument();
        });

        it('renders the invoice PDF buttons in a wrapping row inside a sized INVOICE VALUE column', async () => {
            mockEndorsements([
                endorsement({ taskId: TASK_A, invoiceNumber: 'INV-PDF-1', isStarsTaskCreated: false, invoiceDocumentUrl: '/api/foms-integration/endorsements/INV-PDF-1/document.pdf' }),
            ]);

            render(<FomsEndorsementPanel />);
            const cell = await screen.findByTestId('endorsement-invoice-value-INV-PDF-1');

            expect(cell).toHaveClass('foms-invoice-value-col');
            const card = within(cell).getByTestId('invoice-pdf-card');
            expect(card.tagName).toBe('DIV');
            expect(card).toHaveStyle({ display: 'flex', flexWrap: 'wrap', marginTop: '6px' });
            expect(within(card).getByTestId('invoice-pdf-preview-btn')).toHaveStyle({ whiteSpace: 'nowrap' });
            expect(within(card).getByTestId('invoice-pdf-download-btn')).toHaveStyle({ whiteSpace: 'nowrap' });
        });
    });

    describe('Defect #97 — Task Details invoice PDF placement', () => {
        it('shows Preview / Download in its own Invoice Document grid item, not in the INVOICE NUMBER stat', () => {
            const task: TaskViewTask = {
                taskId: TASK_A,
                taskTitle: '[FOMS Endorsement] Invoice INV-2026-8810 - Horizon Retail Holdings Inc.',
                taskDescription:
                    'Deliver finalized invoice INV-2026-8810 to client Horizon Retail Holdings Inc.\n' +
                    'Amount: ₱89,500.00\n' +
                    'Address: 7th Floor, Commerce Tower, Ortigas Center, Pasig City\n' +
                    'Contact: Atty. Fernando Gomez (09181234567)\n' +
                    'Document: https://stars.blob.core.windows.net/invoices/INV-2026-8810.pdf',
                priority: 'High',
                dueAt: new Date(Date.now() + 86400000).toISOString(),
                taskStatus: 'In Progress',
                assignedEmployee: 'Jane Coordinator',
                assignedTo: 'Jane Coordinator',
                createdByEmployee: 'Ops Manager',
                createdAt: new Date().toISOString(),
            };

            render(<TaskView task={task} />);

            const invoiceNumberCell = screen.getByText('INVOICE NUMBER').closest('.tv-foms-stat-group') as HTMLElement;
            expect(invoiceNumberCell).not.toBeNull();
            expect(within(invoiceNumberCell).queryByTestId('invoice-pdf-card')).not.toBeInTheDocument();

            const docItem = screen.getByTestId('tv-invoice-document-pdf');
            expect(docItem).toHaveClass('tv-foms-grid-item');
            expect(within(docItem).getByText('Invoice Document (PDF)')).toBeInTheDocument();
            expect(within(docItem).getByTestId('invoice-pdf-preview-btn')).toBeInTheDocument();
            expect(within(docItem).getByTestId('invoice-pdf-download-btn')).toBeInTheDocument();
            expect(screen.getByText(/Triggers on client sign-off/i)).toBeInTheDocument();
        });
    });

    describe('Defect #102 — collection alert display', () => {
        const stagedAlert = {
            id: 'pending-ar-77',
            invoiceNumber: 'INV-AR-77',
            clientAccountId: 'CLI-77',
            clientName: 'Acme Logistics Corp.',
            clientContactPerson: 'Ana Cruz',
            clientContactNumber: '09170000077',
            clientAddress: '12 Ayala Avenue, Makati City',
            amountDue: 12345.5,
            dueDate: '2026-12-09T00:00:00Z',
            daysOverdue: 12,
            agingStatus: '1-30',
            alertTimestamp: '2026-12-21T01:00:00Z',
            remarks: 'Awaiting manual review before STARS collection task creation.',
            starsTaskId: null,
            starsTaskNumber: null,
            assignedCoordinatorName: null,
            taskStatus: 'Awaiting Task',
            priorityLevel: 'High',
            workloadAtRouting: 0,
            routingStatus: 'Awaiting Manual Review',
        };

        const taskFallbackCalls = () =>
            (api.get as any).mock.calls.filter(([url]: [string]) => url.includes('[Collection Follow-up]'));

        it('uses an empty successful response as is, without the /api/Task fallback or an error banner', async () => {
            render(<FomsGraphRoutingPanel />);

            await waitFor(() => expect(api.get).toHaveBeenCalledWith('/api/foms-integration/collection-alerts'));
            await waitFor(() => expect(within(screen.getByTestId('collection-awaiting-tab')).getByText('0')).toBeInTheDocument());
            expect(taskFallbackCalls()).toHaveLength(0);
            expect(screen.queryByTestId('collection-alerts-error-banner')).not.toBeInTheDocument();
        });

        it('lists a staged pending-ar alert under Awaiting STARS Task with contact, address, aging and amount', async () => {
            (api.get as any).mockImplementation((url: string) =>
                url === '/api/foms-integration/collection-alerts'
                    ? Promise.resolve({ data: { isSuccess: true, data: [stagedAlert] } })
                    : Promise.resolve({ data: { isSuccess: true, data: [] } }));

            render(<FomsGraphRoutingPanel />);

            expect(await screen.findByText('INV-AR-77')).toBeInTheDocument();
            expect(within(screen.getByTestId('collection-awaiting-tab')).getByText('1')).toBeInTheDocument();
            expect(within(screen.getByTestId('collection-active-tab')).getByText('0')).toBeInTheDocument();
            const row = screen.getByText('INV-AR-77').closest('tr') as HTMLElement;
            expect(within(row).getByText('₱12,345.50')).toBeInTheDocument();
            expect(within(row).getByText('1-30 (12d)')).toBeInTheDocument();
            expect(screen.getByTestId('alert-contact-INV-AR-77')).toHaveTextContent('Ana Cruz · 09170000077');
            expect(screen.getByTestId('alert-address-INV-AR-77')).toHaveTextContent('12 Ayala Avenue, Makati City');
            expect(within(row).getByText('Awaiting Manual Review')).toBeInTheDocument();
            expect(taskFallbackCalls()).toHaveLength(0);
        });

        it('keeps a staged alert with null aging fields renderable', async () => {
            (api.get as any).mockImplementation((url: string) =>
                url === '/api/foms-integration/collection-alerts'
                    ? Promise.resolve({ data: { isSuccess: true, data: [{ ...stagedAlert, agingStatus: null, daysOverdue: null }] } })
                    : Promise.resolve({ data: { isSuccess: true, data: [] } }));

            render(<FomsGraphRoutingPanel />);

            expect(await screen.findByText('INV-AR-77')).toBeInTheDocument();
            expect(screen.getByText('1-30 (0d)')).toBeInTheDocument();
        });

        it('shows an error banner on an HTTP failure, falls back to collection tasks, and recovers on Retry', async () => {
            let alertsCalls = 0;
            (api.get as any).mockImplementation((url: string) => {
                if (url === '/api/foms-integration/collection-alerts') {
                    alertsCalls += 1;
                    return alertsCalls === 1
                        ? Promise.reject({ response: { status: 500, data: { message: 'Internal Server Error' } } })
                        : Promise.resolve({ data: { isSuccess: true, data: [stagedAlert] } });
                }
                return Promise.resolve({ data: { isSuccess: true, data: [] } });
            });

            render(<FomsGraphRoutingPanel />);

            const banner = await screen.findByTestId('collection-alerts-error-banner');
            expect(banner).toHaveTextContent('Internal Server Error');
            await waitFor(() => expect(taskFallbackCalls()).toHaveLength(1));

            fireEvent.click(within(banner).getByTestId('collection-alerts-retry-btn'));

            expect(await screen.findByText('INV-AR-77')).toBeInTheDocument();
            await waitFor(() => expect(screen.queryByTestId('collection-alerts-error-banner')).not.toBeInTheDocument());
            expect(alertsCalls).toBe(2);
        });
    });
});
