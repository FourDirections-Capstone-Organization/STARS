import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import React from 'react';
import DmsDeliveryTab from '../components/DmsDeliveryTab/DmsDeliveryTab';

const mockGet = vi.fn();
const mockPost = vi.fn();

vi.mock('../api', () => ({
    default: {
        get: (...args: any[]) => mockGet(...args),
        post: (...args: any[]) => mockPost(...args),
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

const TASK_ID = 'task-505';
const SYNC_URL = `/api/dms-integration/tasks/${TASK_ID}/sync`;

// DMS reported Delivered, but the POD has not reached STARS yet.
const deliveredWithoutPod = {
    taskId: TASK_ID,
    taskTitle: 'Deliver Package 505',
    dmsOrderId: 505,
    dmsWaybillNo: 'WB-2026-505',
    dmsStatus: 'Delivered',
    dmsRawStatus: 'Delivered',
    courierFullName: 'Maria Santos',
    courierEmployeeId: 'EMP-011',
};

const syncCalls = () => mockPost.mock.calls.filter(c => c[0] === SYNC_URL).length;

const advance = async (ms: number) => {
    await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
    });
};

const openDelivery = async () => {
    render(<DmsDeliveryTab tasks={[]} onViewTask={vi.fn()} />);
    await waitFor(() => expect(screen.getByText(/WB-2026-505/i)).toBeInTheDocument());
    fireEvent.click(screen.getByText(/WB-2026-505/i));
    await waitFor(() => expect(mockGet).toHaveBeenCalledWith(`/api/dms-integration/tasks/${TASK_ID}/pod`));
};

describe('RC-POD-4: DmsDeliveryTab keeps a bounded poll while Delivered has no POD', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.useFakeTimers({ shouldAdvanceTime: true });
        mockGet.mockImplementation((url: string) => {
            if (url === '/api/integration/dms/performance-summary') {
                return Promise.resolve({ data: { totalDeliveries: 1, onTimeCount: 1, lateCount: 0, onTimePercentage: 100 } });
            }
            if (url === '/api/dms-integration/deliveries') return Promise.resolve({ data: [deliveredWithoutPod] });
            if (url === `/api/dms-integration/tasks/${TASK_ID}/delivery-details`) return Promise.resolve({ data: deliveredWithoutPod });
            if (url === `/api/dms-integration/tasks/${TASK_ID}/pod`) {
                return Promise.resolve({ data: { taskId: TASK_ID, podUrl: null, downloadUrl: null } });
            }
            return Promise.resolve({ data: [] });
        });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('re-syncs every 3s, renders the POD as soon as sync returns it, then stops polling', async () => {
        let syncCount = 0;
        mockPost.mockImplementation((url: string) => {
            if (url !== SYNC_URL) return Promise.resolve({ data: {} });
            syncCount += 1;
            // The second sync comes back with the POD that DMS's M2M /pod endpoint delivered.
            const data = syncCount >= 2
                ? { ...deliveredWithoutPod, podUrl: 'data:image/png;base64,iVBORw0KGgo=', podFileName: 'POD-WB-2026-505.png' }
                : deliveredWithoutPod;
            return Promise.resolve({ data: { isSuccess: true, data } });
        });

        await openDelivery();
        expect(screen.getByTestId('dms-pod-empty')).toBeInTheDocument();
        expect(syncCalls()).toBe(0);

        await advance(3100);
        expect(syncCalls()).toBe(1);

        await advance(3100);
        expect(syncCalls()).toBe(2);
        await waitFor(() => expect(screen.getByTestId('dms-pod-content')).toBeInTheDocument());

        // POD is in: no further polling, no page refresh or manual Sync needed.
        await advance(20000);
        expect(syncCalls()).toBe(2);
    });

    it('gives up after 5 attempts when the POD never arrives', async () => {
        mockPost.mockImplementation((url: string) =>
            Promise.resolve(url === SYNC_URL ? { data: { isSuccess: true, data: deliveredWithoutPod } } : { data: {} })
        );

        await openDelivery();
        for (let i = 0; i < 8; i++) {
            await advance(3100);
        }

        expect(syncCalls()).toBe(5);
        expect(screen.getByTestId('dms-pod-empty')).toBeInTheDocument();
    });

    it('does not poll a Delivered order that already has its POD', async () => {
        const withPod = { ...deliveredWithoutPod, podUrl: 'data:image/png;base64,iVBORw0KGgo=' };
        mockGet.mockImplementation((url: string) => {
            if (url === '/api/dms-integration/deliveries') return Promise.resolve({ data: [withPod] });
            if (url === `/api/dms-integration/tasks/${TASK_ID}/delivery-details`) return Promise.resolve({ data: withPod });
            return Promise.resolve({ data: [] });
        });
        mockPost.mockResolvedValue({ data: {} });

        render(<DmsDeliveryTab tasks={[]} onViewTask={vi.fn()} />);
        await waitFor(() => expect(screen.getByText(/WB-2026-505/i)).toBeInTheDocument());
        fireEvent.click(screen.getByText(/WB-2026-505/i));
        await waitFor(() => expect(screen.getByTestId('dms-pod-content')).toBeInTheDocument());

        await advance(15000);
        expect(syncCalls()).toBe(0);
    });
});
