import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import PreDeliveryTab, { DmsPendingOrder } from '../components/PreDeliveryTab/PreDeliveryTab';
import { syncDmsTaskCompleted } from '../utils/dmsSyncUtils';
import api from '../api';

vi.mock('../api', () => ({
    default: {
        get: vi.fn(),
        post: vi.fn(),
        put: vi.fn(),
    },
}));

vi.mock('../components/Toast/Toast', () => ({
    useToast: () => ({
        success: vi.fn(),
        error: vi.fn(),
        info: vi.fn(),
    }),
}));

const makeOrder = (overrides: Partial<DmsPendingOrder>): DmsPendingOrder => ({
    orderId: 100,
    waybillNo: 'WB-2026-000100',
    clientName: 'Alpha Logistics',
    clientType: 'Corporate',
    contactNumber: '09171112222',
    senderAddress: 'Makati City',
    recipientName: 'Default Recipient',
    recipientContact: '09181112222',
    recipientAddress: 'Ortigas, Pasig',
    area: 'Pasig',
    route: 'Route A',
    status: 'Pending',
    taskType: 'Delivery',
    packageType: 'Box',
    packageDescription: 'Office Supplies',
    itemCount: 1,
    weight: '2.0 kg',
    priority: 'Normal',
    orderDate: '2026-12-01T08:00:00Z',
    expectedDelivery: '2026-12-05',
    ...overrides,
});

describe('Phase 4: PreDeliveryTab Latest-Order Sorting & Call Optimizations', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
    });

    it('FE-OPT-1: ranks newly created order (highest createdAt) as #1 even against an older order with a future orderDate', async () => {
        const olderFutureDateOrder = makeOrder({
            orderId: 101,
            waybillNo: 'WB-OLD-FUTURE',
            recipientName: 'Older Future OrderDate',
            orderDate: '2099-01-01T00:00:00Z',
            createdAt: '2026-12-01T08:00:00Z',
        });

        const newestCreatedOrder = makeOrder({
            orderId: 205,
            waybillNo: 'WB-NEWEST-CREATED',
            recipientName: 'Newest Created Order',
            orderDate: '2026-12-02T09:00:00Z',
            createdAt: '2026-12-02T09:15:30Z',
        });

        (api.get as any).mockResolvedValue({ data: { data: [olderFutureDateOrder, newestCreatedOrder] } });

        render(<PreDeliveryTab onCreateTaskForOrder={vi.fn()} />);

        await waitFor(() => {
            expect(screen.getByText('WB-NEWEST-CREATED')).toBeInTheDocument();
            expect(screen.getByText('WB-OLD-FUTURE')).toBeInTheDocument();
        });

        const rows = screen.getAllByRole('row').slice(1); // skip header row
        expect(rows[0]).toHaveTextContent('WB-NEWEST-CREATED');
        expect(rows[1]).toHaveTextContent('WB-OLD-FUTURE');
    });

    it('FE-OPT-1: ranks newly created order (highest orderId) as #1 when createdAt is absent', async () => {
        const olderFutureDateOrder = makeOrder({
            orderId: 101,
            waybillNo: 'WB-OLD-101',
            recipientName: 'Older Order 101',
            orderDate: '2099-01-01T00:00:00Z',
        });

        const newestByIdOrder = makeOrder({
            orderId: 300,
            waybillNo: 'WB-NEW-300',
            recipientName: 'Newest Order 300',
            orderDate: '2026-12-02T09:00:00Z',
        });

        (api.get as any).mockResolvedValue({ data: { data: [olderFutureDateOrder, newestByIdOrder] } });

        render(<PreDeliveryTab onCreateTaskForOrder={vi.fn()} />);

        await waitFor(() => {
            expect(screen.getByText('WB-NEW-300')).toBeInTheDocument();
        });

        const rows = screen.getAllByRole('row').slice(1);
        expect(rows[0]).toHaveTextContent('WB-NEW-300');
        expect(rows[1]).toHaveTextContent('WB-OLD-101');
    });

    it('FE-OPT-2: deduplicates concurrent /api/dms-integration/pending-orders calls on overlapping refresh triggers', async () => {
        let resolveFirst!: (val: any) => void;
        const firstPromise = new Promise((resolve) => {
            resolveFirst = resolve;
        });

        (api.get as any).mockImplementation((url: string) => {
            if (url === '/api/dms-integration/pending-orders') {
                return firstPromise;
            }
            return Promise.resolve({ data: { data: [] } });
        });

        const { rerender } = render(<PreDeliveryTab onCreateTaskForOrder={vi.fn()} refreshPendingTrigger={0} />);

        // Trigger overlapping refreshes while initial fetch is still in flight
        window.dispatchEvent(new CustomEvent('stars:dms-task-created', { detail: { orderId: 999 } }));
        rerender(<PreDeliveryTab onCreateTaskForOrder={vi.fn()} refreshPendingTrigger={1} />);

        resolveFirst({ data: { data: [] } });

        await waitFor(() => {
            const pendingCalls = (api.get as any).mock.calls.filter(
                (c: any[]) => c[0] === '/api/dms-integration/pending-orders'
            );
            expect(pendingCalls).toHaveLength(1);
        });
    });

    it('FE-OPT-4: syncDmsTaskCompleted does not call /api/dms-integration/pending-orders for already-linked tasks', async () => {
        (api.get as any).mockResolvedValue({
            data: {
                data: {
                    dmsWaybillNo: 'WB-LINKED-1',
                    dmsOrderId: 555,
                    syncStatus: 'Pending',
                    recipientName: 'Linked Recipient',
                    itemCount: 0,
                    taskType: '',
                    packageType: '',
                    weight: '',
                },
            },
        });
        (api.put as any).mockResolvedValue({ data: { success: true } });

        await syncDmsTaskCompleted('42');

        const pendingCalls = (api.get as any).mock.calls.filter(
            (c: any[]) => c[0] === '/api/dms-integration/pending-orders'
        );
        expect(pendingCalls).toHaveLength(0);
    });
});
