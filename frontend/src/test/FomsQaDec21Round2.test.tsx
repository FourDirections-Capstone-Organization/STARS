import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import FomsEndorsementPanel, { isEndorsementCompleted } from '../components/FomsFinancialMetrics/FomsEndorsementPanel';
import FomsFinancialMetricsView from '../components/FomsFinancialMetrics/FomsFinancialMetricsView';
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

const TASK_AWAIT = 'aaaaaaaa-0000-4000-8000-0000000000a1';
const TASK_ACTIVE = 'bbbbbbbb-0000-4000-8000-0000000000b2';
const TASK_DONE = 'cccccccc-0000-4000-8000-0000000000c3';
const TASK_FAILED = 'dddddddd-0000-4000-8000-0000000000d4';

const endorsement = (overrides: Record<string, unknown>) => ({
    id: `live-endorse-${overrides.taskId}`,
    taskNumber: 'TK-R2',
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

describe('QA Dec 21 Round 2 — STARS frontend (Defects #103, #104)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
        (api.get as any).mockResolvedValue({ data: { isSuccess: true, data: [] } });
        (api.post as any).mockResolvedValue({ data: { isSuccess: true } });
        (api.put as any).mockResolvedValue({ data: { isSuccess: true, data: {} } });
    });

    describe('Defect #103 — Completed Endorsements section', () => {
        it('classifies completed endorsements by endorsement status or a done STARS task', () => {
            expect(isEndorsementCompleted(endorsement({ endorsementStatus: 'Endorsed' }) as any)).toBe(true);
            expect(isEndorsementCompleted(endorsement({ endorsementStatus: 'Completed' }) as any)).toBe(true);
            expect(isEndorsementCompleted(endorsement({ taskStatus: 'Completed' }) as any)).toBe(true);
            expect(isEndorsementCompleted(endorsement({ taskStatus: 'done' }) as any)).toBe(true);
            expect(isEndorsementCompleted(endorsement({ taskStatus: 'InProgress' }) as any)).toBe(false);
            expect(isEndorsementCompleted(endorsement({ endorsementStatus: 'PendingReview' }) as any)).toBe(false);
        });

        it('splits endorsements into three mutually exclusive tabs', async () => {
            mockEndorsements([
                endorsement({ taskId: TASK_AWAIT, invoiceNumber: 'INV-R2-AWAIT', isStarsTaskCreated: false }),
                endorsement({ taskId: TASK_ACTIVE, invoiceNumber: 'INV-R2-ACTIVE', isStarsTaskCreated: true, taskStatus: 'InProgress' }),
                endorsement({
                    taskId: TASK_DONE, invoiceNumber: 'INV-R2-DONE', isStarsTaskCreated: true, taskStatus: 'Completed',
                    endorsementStatus: 'Endorsed', actualReceivedDate: '2026-12-20T00:00:00Z',
                }),
            ]);

            render(<FomsEndorsementPanel />);

            // Awaiting STARS Task
            await screen.findByText('INV-R2-AWAIT');
            expect(screen.queryByText('INV-R2-ACTIVE')).not.toBeInTheDocument();
            expect(screen.queryByText('INV-R2-DONE')).not.toBeInTheDocument();

            // Active Endorsement Tasks
            fireEvent.click(screen.getByRole('button', { name: /active endorsement tasks/i }));
            await screen.findByText('INV-R2-ACTIVE');
            expect(screen.queryByText('INV-R2-AWAIT')).not.toBeInTheDocument();
            expect(screen.queryByText('INV-R2-DONE')).not.toBeInTheDocument();

            // Completed Endorsements
            fireEvent.click(screen.getByTestId('completed-endorsements-tab'));
            await screen.findByText('INV-R2-DONE');
            expect(screen.queryByText('INV-R2-AWAIT')).not.toBeInTheDocument();
            expect(screen.queryByText('INV-R2-ACTIVE')).not.toBeInTheDocument();
        });

        it('moves an endorsement to Completed Endorsements automatically after its sign-off is recorded', async () => {
            mockEndorsements([
                endorsement({ taskId: TASK_ACTIVE, invoiceNumber: 'INV-R2-SIGN', isStarsTaskCreated: true, taskStatus: 'InProgress', fomsSyncStatus: 'Pending' }),
            ]);
            (api.put as any).mockResolvedValue({
                data: { isSuccess: true, data: { endorsementStatus: 'Endorsed', fomsSyncStatus: 'Synced', actualReceivedDate: '2026-12-21T00:00:00Z' } },
            });

            render(<FomsEndorsementPanel initialSubTab="active" />);
            await screen.findByText('INV-R2-SIGN');

            fireEvent.click(screen.getByRole('button', { name: /actions/i }));
            fireEvent.click(screen.getByRole('button', { name: /record sign-off/i }));
            fireEvent.click(screen.getByRole('button', { name: /confirm endorsement & sync to foms/i }));

            await waitFor(() => expect(mockToastSuccess).toHaveBeenCalledWith(expect.stringContaining('Signed copy recorded!')));
            await waitFor(() => expect(screen.queryByText('INV-R2-SIGN')).not.toBeInTheDocument());

            fireEvent.click(screen.getByTestId('completed-endorsements-tab'));
            expect(await screen.findByText('INV-R2-SIGN')).toBeInTheDocument();
        });

        it('lists a completed endorsement with a failed FOMS sync under Completed and still allows Retry', async () => {
            mockEndorsements([
                endorsement({
                    taskId: TASK_FAILED, invoiceNumber: 'INV-R2-FAILED', isStarsTaskCreated: true, taskStatus: 'Completed',
                    endorsementStatus: 'Completed', fomsSyncStatus: 'Failed',
                }),
            ]);

            render(<FomsEndorsementPanel initialSubTab="completed" />);
            await screen.findByText('INV-R2-FAILED');

            expect(screen.getByTestId('foms-sync-failed-badge')).toBeInTheDocument();
            fireEvent.click(screen.getByTestId('retry-sync-to-foms-btn-INV-R2-FAILED'));

            await waitFor(() => expect(api.post).toHaveBeenCalledWith(expect.stringContaining(TASK_FAILED), expect.anything()));
            await waitFor(() => expect(screen.queryByTestId('foms-sync-failed-badge')).not.toBeInTheDocument());

            // Not duplicated into the Active tab.
            fireEvent.click(screen.getByRole('button', { name: /active endorsement tasks/i }));
            expect(screen.queryByText('INV-R2-FAILED')).not.toBeInTheDocument();
        });
    });

    describe('Defect #104 — Recent Invoices table', () => {
        it('no longer renders an Invoice Status column', async () => {
            localStorage.setItem('userRole', 'Manager');
            (api.get as any).mockImplementation((url: string) => {
                if (url === '/api/integration/foms/dashboard-summary') {
                    return Promise.resolve({
                        data: {
                            isSuccess: true,
                            data: {
                                totalOutstandingBalance: 1500,
                                totalOverdueBalance: 0,
                                totalInvoicesTracked: 1,
                                overdueInvoicesCount: 0,
                                paidInvoicesCount: 0,
                                pendingInvoicesCount: 1,
                                disputedInvoicesCount: 0,
                                dueSoonInvoicesCount: 0,
                                lastUpdatedAt: new Date().toISOString(),
                                topOutstandingClients: [],
                                recentInvoices: [
                                    {
                                        invoiceNumber: 'INV-R2-RECENT',
                                        clientName: 'Recent Client',
                                        clientAccountId: 'CLI-R2',
                                        invoiceStatus: 'Approved',
                                        paymentStatus: 'Unpaid',
                                        dueStatus: 'Current',
                                        agingBucket: 'Current',
                                        totalAmount: 1500,
                                        outstandingBalance: 1500,
                                        nextDueDate: '2026-12-31',
                                        lastUpdatedFromFoms: new Date().toISOString(),
                                    },
                                ],
                            },
                        },
                    });
                }
                return Promise.resolve({ data: { isSuccess: true, data: [] } });
            });

            render(<FomsFinancialMetricsView />);
            fireEvent.click(await screen.findByTestId('foms-tab-recent-invoices'));

            const row = await screen.findByTestId('foms-recent-invoice-row');
            const table = row.closest('table')!;
            const headers = within(table).getAllByRole('columnheader').map(h => h.textContent?.trim());

            expect(headers).not.toContain('Invoice Status');
            expect(headers).toEqual([
                'Invoice #',
                'Client Enterprise',
                'Payment Status',
                'Aging / Due Bucket',
                'Total Amount',
                'Outstanding Balance',
                'Due Date & Updated',
            ]);
            expect(row.querySelectorAll('td')).toHaveLength(headers.length);
            expect(within(row).queryByText('Approved')).not.toBeInTheDocument();
        });
    });
});
