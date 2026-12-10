import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import DmsDeliveryTab from '../components/DmsDeliveryTab/DmsDeliveryTab';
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
    },
}));

vi.mock('../components/Toast/Toast', () => ({
    useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }),
}));

const DELIVERIES_URL = '/api/dms-integration/deliveries';

const deliveryCalls = () =>
    (api.get as any).mock.calls.filter((c: any[]) => c[0] === DELIVERIES_URL).length;

const setDocumentHidden = (hidden: boolean) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
};

describe('Phase 4: DMS header aligned with the FOMS live feed header', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        setDocumentHidden(false);
        (api.get as any).mockImplementation((url: string) => {
            if (url === DELIVERIES_URL) {
                return Promise.resolve({
                    data: {
                        isSuccess: true,
                        data: [
                            {
                                taskId: 'task-hdr-01',
                                taskTitle: 'Header Alignment Delivery',
                                recipientName: 'Alice Green',
                                deliveryAddress: 'Ortigas Center, Pasig',
                                dmsWaybillNo: 'WB-HDR-001',
                                dmsOrderId: 101,
                                dmsStatus: 'In Transit',
                                dmsRawStatus: 'In Transit',
                                syncStatus: 'Synced',
                                createdAt: new Date().toISOString(),
                            },
                        ],
                    },
                });
            }
            return Promise.resolve({ data: { isSuccess: true, data: null } });
        });
    });

    afterEach(() => {
        vi.useRealTimers();
        setDocumentHidden(false);
    });

    it('shows "Delivery Management" with the Live DMS Feed beacon and no "(DMS Integration)" suffix', async () => {
        render(<DmsDeliveryTab onViewTask={vi.fn()} />);

        expect(screen.getByRole('heading', { level: 2, name: 'Delivery Management' })).toBeInTheDocument();
        expect(screen.queryByText(/\(DMS Integration\)/)).not.toBeInTheDocument();
        expect(screen.getByTestId('dms-live-beacon')).toHaveTextContent('Live DMS Feed');

        await waitFor(() => expect(screen.getByText('Synced Just now')).toBeInTheDocument());
    });

    it('removes the Live Sync ON/OFF toggle and replaces Refresh with Sync Now', async () => {
        render(<DmsDeliveryTab onViewTask={vi.fn()} />);

        await waitFor(() => expect(screen.getByRole('button', { name: /sync now/i })).toBeEnabled());
        expect(screen.queryByText(/Live Sync (ON|OFF)/)).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^refresh$/i })).not.toBeInTheDocument();
    });

    it('EC-10: pauses 8s polling while the tab is hidden and Sync Now refreshes immediately', async () => {
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
        render(<DmsDeliveryTab onViewTask={vi.fn()} />);

        await waitFor(() => expect(screen.getByRole('button', { name: /sync now/i })).toBeEnabled());
        const afterInitialLoad = deliveryCalls();

        setDocumentHidden(true);
        await act(async () => { vi.advanceTimersByTime(24000); });
        expect(deliveryCalls()).toBe(afterInitialLoad);

        setDocumentHidden(false);
        await act(async () => { vi.advanceTimersByTime(8000); });
        await waitFor(() => expect(deliveryCalls()).toBe(afterInitialLoad + 1));

        fireEvent.click(screen.getByRole('button', { name: /sync now/i }));
        await waitFor(() => expect(deliveryCalls()).toBe(afterInitialLoad + 2));
        await waitFor(() => expect(screen.getByText('Synced Just now')).toBeInTheDocument());
    });
});

describe('Phase 4: FOMS Collection Alerts tab has no AUTOMATED pill', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        (api.get as any).mockImplementation((url: string) => {
            if (url.includes('dashboard-summary')) {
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
                            lastUpdatedAt: new Date().toISOString(),
                            topOutstandingClients: [],
                        },
                    },
                });
            }
            return Promise.resolve({ data: { isSuccess: true, data: { items: [] } } });
        });
    });

    it('renders the Collection Alerts tab label without a badge', async () => {
        const { container } = render(<FomsFinancialMetricsView />);
        await waitFor(() => expect(screen.getByRole('button', { name: /sync now/i })).toBeEnabled());

        const tab = screen.getByRole('button', { name: /collection alerts/i });
        expect(tab).toHaveTextContent(/^Collection Alerts$/);
        expect(screen.queryByText(/^automated$/i)).not.toBeInTheDocument();
        expect(container.querySelector('.foms-tab-badge')).toBeNull();
    });
});
