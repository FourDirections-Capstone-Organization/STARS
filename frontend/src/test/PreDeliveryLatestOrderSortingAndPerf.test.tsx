import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import PreDeliveryTab, { DmsPendingOrder } from '../components/PreDeliveryTab/PreDeliveryTab';
import { syncDmsTaskCompleted, recordCreatedDmsOrder, getCreatedDmsOrderKeys } from '../utils/dmsSyncUtils';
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

// DMS reuses auto-increment order IDs after a reseed: the waybill decides whether a pending order
// is already a STARS task; orderId only counts when either side has no waybill (same rule as the backend).
describe('DMS order ID collision: waybill-authoritative dedup', () => {
    const newOrder = makeOrder({ orderId: 205, waybillNo: 'WB-2026-918672', recipientName: 'New Lazada Recipient' });

    const pendingCount = () =>
        screen.getByRole('button', { name: /Awaiting STARS Task/ }).querySelector('.pre-delivery-tab-count')?.textContent;

    const mockApi = (pending: DmsPendingOrder[], deliveries: any[] = []) => {
        (api.get as any).mockImplementation((url: string) => {
            if (url === '/api/dms-integration/pending-orders') return Promise.resolve({ data: { data: pending } });
            if (url === '/api/dms-integration/deliveries') return Promise.resolve({ data: { data: deliveries } });
            return Promise.resolve({ data: { data: [] } });
        });
    };

    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
    });

    it('Edge 5: a known task with the same dmsOrderId but a different waybill does not hide the new order', async () => {
        const sameWaybillOrder = makeOrder({ orderId: 150, waybillNo: 'WB-2026-000150', recipientName: 'Linked By Waybill' });
        const legacyOrder = makeOrder({ orderId: 402, waybillNo: 'WB-2026-000402', recipientName: 'Linked Legacy Row' });
        mockApi([newOrder, sameWaybillOrder, legacyOrder]);

        const tasks = [
            { id: 't-old-205', title: 'Delivery to Old Recipient', status: 'Completed', deliveryDetails: { dmsOrderId: 205, dmsWaybillNo: 'WB-2026-000205' } },
            { id: 't-150', title: 'Delivery to Linked Recipient', status: 'In Progress', deliveryDetails: { dmsOrderId: 777, dmsWaybillNo: ' wb-2026-000150 ' } },
            { id: 't-402', title: 'Delivery to Legacy Recipient', status: 'In Progress', deliveryDetails: { dmsOrderId: 402, dmsWaybillNo: null } },
        ];

        render(<PreDeliveryTab tasks={tasks} onCreateTaskForOrder={vi.fn()} />);

        await waitFor(() => expect(screen.getByText('WB-2026-918672')).toBeInTheDocument());
        expect(screen.queryByText('WB-2026-000150')).not.toBeInTheDocument();
        expect(screen.queryByText('WB-2026-000402')).not.toBeInTheDocument();
        expect(pendingCount()).toBe('1');
    });

    it('Edge 5: a live delivery with the same dmsOrderId but a different waybill does not hide the new order', async () => {
        const sameWaybillOrder = makeOrder({ orderId: 301, waybillNo: 'WB-2026-000301', recipientName: 'Linked By Waybill' });
        const legacyOrder = makeOrder({ orderId: 402, waybillNo: 'WB-2026-000402', recipientName: 'Linked Legacy Row' });
        mockApi([newOrder, sameWaybillOrder, legacyOrder], [
            { taskId: 'd-old-205', dmsOrderId: 205, dmsWaybillNo: 'WB-2026-000205' },
            { taskId: 'd-301', dmsOrderId: 999, dmsWaybillNo: 'wb-2026-000301' },
            { taskId: 'd-402', dmsOrderId: 402, dmsWaybillNo: null },
        ]);

        render(<PreDeliveryTab onCreateTaskForOrder={vi.fn()} />);
        await waitFor(() => expect(screen.getByText('WB-2026-918672')).toBeInTheDocument());

        // Live deliveries load when leaving the pending sub-tab
        fireEvent.click(screen.getByRole('button', { name: /Active Validation Tasks/ }));
        await waitFor(() =>
            expect((api.get as any).mock.calls.some((c: any[]) => c[0] === '/api/dms-integration/deliveries')).toBe(true)
        );
        fireEvent.click(screen.getByRole('button', { name: /Awaiting STARS Task/ }));

        await waitFor(() => expect(pendingCount()).toBe('1'));
        expect(screen.getByText('WB-2026-918672')).toBeInTheDocument();
        expect(screen.queryByText('WB-2026-000301')).not.toBeInTheDocument();
        expect(screen.queryByText('WB-2026-000402')).not.toBeInTheDocument();
    });

    it('Edge 6: a legacy bare orderId in localStorage does not hide a new order that has a waybill', async () => {
        const waybilllessOrder = makeOrder({ orderId: 206, waybillNo: '', recipientName: 'Waybillless Legacy Order' });
        localStorage.setItem('stars_created_dms_orders', JSON.stringify(['205', '206']));
        mockApi([newOrder, waybilllessOrder]);

        render(<PreDeliveryTab onCreateTaskForOrder={vi.fn()} />);

        await waitFor(() => expect(screen.getByText('WB-2026-918672')).toBeInTheDocument());
        // Waybill-less orders still fall back to the bare orderId
        expect(screen.queryByText('Waybillless Legacy Order')).not.toBeInTheDocument();
        expect(pendingCount()).toBe('1');
    });

    it('Edge 6: recordCreatedDmsOrder stores only the normalized waybill, and that hides exactly that order', async () => {
        recordCreatedDmsOrder(205, '  WB-2026-918672 ');
        recordCreatedDmsOrder(206);
        expect(JSON.parse(localStorage.getItem('stars_created_dms_orders') || '[]')).toEqual(['wb-2026-918672', '206']);

        const otherOrder = makeOrder({ orderId: 205, waybillNo: 'WB-2026-000205', recipientName: 'Older Reused Id' });
        mockApi([newOrder, otherOrder]);

        render(<PreDeliveryTab onCreateTaskForOrder={vi.fn()} />);

        await waitFor(() => expect(screen.getByText('WB-2026-000205')).toBeInTheDocument());
        expect(screen.queryByText('WB-2026-918672')).not.toBeInTheDocument();
        expect(pendingCount()).toBe('1');
    });

    it('Edge 6: keys stored with original waybill casing (AIAssignmentView) are normalized on read', () => {
        localStorage.setItem('stars_created_dms_orders', JSON.stringify(['WB-2026-918672 ', 205]));
        const keys = getCreatedDmsOrderKeys();
        expect(keys.has('wb-2026-918672')).toBe(true);
        expect(keys.has('205')).toBe(true);
    });
});
