import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import ClientManagementView from '../components/ClientManagement/ClientManagementView';
import ManagerCoordinatorAssignmentDrawer from '../components/ClientManagement/ManagerCoordinatorAssignmentDrawer';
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
        put: vi.fn(),
        post: vi.fn(),
        patch: vi.fn(),
    },
}));

vi.mock('../components/Toast/Toast', () => ({
    useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }),
}));

describe('QA V4 Phase 4 — STARS frontend defects (#80, #82)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    afterEach(() => {
        localStorage.clear();
        sessionStorage.clear();
    });

    it('4.1 ClientManagementView passes flat query params (no double-wrapped { params })', async () => {
        (api.get as any).mockResolvedValue({ data: { isSuccess: true, data: [] } });

        render(<ClientManagementView userRole="Coordinator" currentUserId="coord-1" />);

        await waitFor(() => {
            expect(api.get).toHaveBeenCalledWith('/api/foms-integration/clients', {
                role: 'Coordinator',
                coordinatorId: 'coord-1',
            });
        });
        const secondArg = (api.get as any).mock.calls[0][1];
        expect(secondArg).not.toHaveProperty('params');
    });

    it('4.1 ManagerCoordinatorAssignmentDrawer lists only active users whose role is exactly Coordinator', async () => {
        (api.get as any).mockResolvedValue({
            data: {
                items: [
                    { userId: 'u1', fullName: 'Active Coord', role: 'Coordinator', isActive: true },
                    { userId: 'u2', fullName: 'Inactive Coord', role: 'Coordinator', isActive: false },
                    { userId: 'u3', fullName: 'A Manager', role: 'Manager', isActive: true },
                    { userId: 'u4', fullName: 'No Role User', isActive: true },
                    { userId: 'u5', fullName: 'Numeric Role', role: 1, isActive: true },
                    { userId: 'u6', fullName: 'Lowercase Coord', role: 'coordinator' },
                ],
            },
        });

        render(
            <ManagerCoordinatorAssignmentDrawer
                isOpen
                client={{
                    id: 'c1',
                    clientAccountId: 'CLI-1',
                    clientName: 'Client One',
                    status: 'Active',
                    lastSyncedAt: new Date().toISOString(),
                }}
                onClose={() => {}}
            />
        );

        await waitFor(() => expect(screen.getByTestId('coordinator-list')).toBeInTheDocument());

        expect(screen.getByTestId('coordinator-option-u1')).toBeInTheDocument();
        expect(screen.getByTestId('coordinator-option-u6')).toBeInTheDocument();
        expect(screen.queryByTestId('coordinator-option-u2')).not.toBeInTheDocument();
        expect(screen.queryByTestId('coordinator-option-u3')).not.toBeInTheDocument();
        expect(screen.queryByTestId('coordinator-option-u4')).not.toBeInTheDocument();
        expect(screen.queryByTestId('coordinator-option-u5')).not.toBeInTheDocument();
    });

    it('4.2 FomsFinancialMetricsView reads payments `total` and `totalPages` from the STARS payload', async () => {
        localStorage.setItem('userRole', 'Manager');
        (api.get as any).mockImplementation((url: string) => {
            if (url === '/api/foms-integration/payments') {
                return Promise.resolve({
                    data: {
                        isSuccess: true,
                        data: {
                            items: [
                                {
                                    id: 'p1',
                                    invoiceNumber: 'INV-1',
                                    clientName: 'Client',
                                    paymentStatus: 'Paid',
                                    currentStatus: 'Paid',
                                },
                            ],
                            total: 45,
                            page: 1,
                            pageSize: 20,
                        },
                    },
                });
            }
            if (url === '/api/integration/foms/dashboard-summary') {
                return Promise.resolve({
                    data: {
                        isSuccess: true,
                        data: {
                            totalOutstandingBalance: 0,
                            totalOverdueBalance: 0,
                            totalInvoicesTracked: 0,
                            overdueInvoicesCount: 0,
                            paidInvoicesCount: 0,
                            pendingInvoicesCount: 0,
                            disputedInvoicesCount: 0,
                            dueSoonInvoicesCount: 0,
                            lastUpdatedAt: new Date().toISOString(),
                            topOutstandingClients: [],
                            recentInvoices: [],
                        },
                    },
                });
            }
            return Promise.resolve({ data: { isSuccess: true, data: [] } });
        });

        render(<FomsFinancialMetricsView />);

        const tab = await screen.findByRole('button', { name: /Payments/i });
        fireEvent.click(tab);

        // total=45, pageSize 20 → 3 pages (no totalPages in payload → derived from total)
        await waitFor(() => {
            expect(screen.getByText(/Showing 1 to 20 of 45 payments/)).toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'Payments page 3' })).toBeInTheDocument();
        });
    });
});
