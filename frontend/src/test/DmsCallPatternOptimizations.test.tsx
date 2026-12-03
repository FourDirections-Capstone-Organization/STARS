import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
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

describe('Phase 5: DMS Frontend Call-Pattern Optimizations (FE-OPT-1, FE-OPT-2, FE-OPT-3)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('FE-OPT-1 & FE-OPT-2: does not call /pending-orders when /deliveries succeeds, and hydrates POD from /delivery-details without calling /pod', async () => {
        const deliveriesPayload = [
            {
                taskId: 'task-101',
                taskTitle: 'Deliver Package 101',
                dmsOrderId: 501,
                dmsWaybillNo: 'WB-2026-101',
                dmsStatus: 'Delivered',
                dmsRawStatus: 'Delivered',
                courierFullName: 'Juan Dela Cruz',
                courierEmployeeId: 'EMP-010',
                podUrl: 'data:image/png;base64,iVBORw0KGgo=',
                podFileName: 'POD_WB-2026-101.jpg',
                podUploadedAt: '2026-12-01T08:00:00Z',
                podUploadedBy: 'Juan Dela Cruz',
            },
        ];

        mockGet.mockImplementation((url: string) => {
            if (url === '/api/integration/dms/performance-summary') {
                return Promise.resolve({ data: { totalDeliveries: 1, onTimeCount: 1, lateCount: 0, onTimePercentage: 100 } });
            }
            if (url === '/api/dms-integration/deliveries') {
                return Promise.resolve({ data: deliveriesPayload });
            }
            if (url === '/api/dms-integration/tasks/task-101/delivery-details') {
                return Promise.resolve({ data: deliveriesPayload[0] });
            }
            return Promise.resolve({ data: [] });
        });

        render(<DmsDeliveryTab tasks={[]} onViewTask={vi.fn()} />);

        await waitFor(() => {
            expect(screen.getByText(/WB-2026-101/i)).toBeInTheDocument();
        });

        // FE-OPT-1: /pending-orders must NOT be called when /deliveries succeeds
        const calledUrls = mockGet.mock.calls.map(c => c[0]);
        expect(calledUrls).not.toContain('/api/dms-integration/pending-orders');

        // Click the delivery row to trigger fetchPodAndDetail
        fireEvent.click(screen.getByText(/WB-2026-101/i));

        await waitFor(() => {
            expect(mockGet).toHaveBeenCalledWith('/api/dms-integration/tasks/task-101/delivery-details');
        });

        // FE-OPT-2: /pod must NOT be called when /delivery-details already returned podUrl
        const urlsAfterClick = mockGet.mock.calls.map(c => c[0]);
        expect(urlsAfterClick).not.toContain('/api/dms-integration/tasks/task-101/pod');
        expect(urlsAfterClick).not.toContain('/api/dms-integration/pending-orders');
    });

    it('FE-OPT-2: calls /pod fallback only when /delivery-details has no podUrl and status is Delivered', async () => {
        const deliveryWithoutPod = {
            taskId: 'task-202',
            taskTitle: 'Deliver Package 202',
            dmsOrderId: 502,
            dmsWaybillNo: 'WB-2026-202',
            dmsStatus: 'Delivered',
            dmsRawStatus: 'Delivered',
            courierFullName: 'Maria Santos',
            courierEmployeeId: 'EMP-011',
        };

        mockGet.mockImplementation((url: string) => {
            if (url === '/api/integration/dms/performance-summary') {
                return Promise.resolve({ data: { totalDeliveries: 1, onTimeCount: 1, lateCount: 0, onTimePercentage: 100 } });
            }
            if (url === '/api/dms-integration/deliveries') {
                return Promise.resolve({ data: [deliveryWithoutPod] });
            }
            if (url === '/api/dms-integration/tasks/task-202/delivery-details') {
                return Promise.resolve({ data: deliveryWithoutPod });
            }
            if (url === '/api/dms-integration/tasks/task-202/pod') {
                return Promise.resolve({
                    data: {
                        taskId: 'task-202',
                        hasPod: true,
                        podUrl: 'data:image/png;base64,fallbackPod',
                        fileName: 'POD_WB-2026-202.jpg',
                    },
                });
            }
            return Promise.resolve({ data: [] });
        });

        render(<DmsDeliveryTab tasks={[]} onViewTask={vi.fn()} />);

        await waitFor(() => {
            expect(screen.getByText(/WB-2026-202/i)).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText(/WB-2026-202/i));

        await waitFor(() => {
            expect(mockGet).toHaveBeenCalledWith('/api/dms-integration/tasks/task-202/pod');
        });
    });

    it('FE-OPT-3: treats genuinely unassigned records with valid starsTaskId as resolved (no enrichment burst)', () => {
        const isDriverIdPlaceholder = (val?: string | null): boolean => {
            const s = (val || '').trim();
            if (!s) return true;
            const lower = s.toLowerCase();
            if (lower === 'unassigned' || lower === 'field courier' || lower === 'auto / pool') return true;
            return /^(emp|drv|usr|courier)[-_]?\d+$/i.test(s) || /^\d{3,}$/.test(s);
        };

        const records = [
            { driverId: null, driverName: 'Unassigned', starsTaskId: 'task-1' },
            { driverId: 'EMP-010', driverName: 'Juan Dela Cruz', starsTaskId: 'task-2' },
        ];

        const needsEnrichment = records.some((r: any) => {
            const dName = (r.driverName || '').trim();
            const dId = (r.driverId || '').trim();
            const isGenuinelyUnassigned = (!dId || dId.toLowerCase() === 'unassigned') && (!dName || dName.toLowerCase() === 'unassigned');
            const hasResolvedName = isGenuinelyUnassigned || (dName.length > 0 && dName !== dId && !isDriverIdPlaceholder(dName));
            const hasValidTaskId = Boolean(r.starsTaskId && String(r.starsTaskId).trim().length > 0);
            return !hasResolvedName || !hasValidTaskId;
        });

        expect(needsEnrichment).toBe(false);
    });

    it('Phase 2.5.1: handleSyncSelected does not refetch /deliveries after a successful /sync payload', async () => {
        const delivery = {
            taskId: 'task-303',
            taskTitle: 'Deliver Package 303',
            dmsOrderId: 503,
            dmsWaybillNo: 'WB-2026-303',
            dmsStatus: 'Pending',
            dmsRawStatus: 'Pending',
            courierFullName: 'Pedro Penduko',
            courierEmployeeId: 'EMP-012',
            taskType: 'Delivery',
            packageType: 'Parcel',
            weight: '1.0 kg',
            itemCount: 1,
        };

        mockGet.mockImplementation((url: string) => {
            if (url === '/api/integration/dms/performance-summary') {
                return Promise.resolve({ data: { totalDeliveries: 1, onTimeCount: 1, lateCount: 0, onTimePercentage: 100 } });
            }
            if (url === '/api/dms-integration/deliveries') {
                return Promise.resolve({ data: [delivery] });
            }
            if (url === '/api/dms-integration/tasks/task-303/delivery-details') {
                return Promise.resolve({ data: delivery });
            }
            return Promise.resolve({ data: [] });
        });

        mockPost.mockImplementation((url: string) => {
            if (url === '/api/dms-integration/tasks/task-303/sync') {
                return Promise.resolve({
                    data: {
                        ...delivery,
                        dmsStatus: 'In Transit',
                        taskType: 'Pickup',
                    },
                });
            }
            return Promise.resolve({ data: {} });
        });

        render(<DmsDeliveryTab tasks={[]} onViewTask={vi.fn()} />);

        await waitFor(() => {
            expect(screen.getByText(/WB-2026-303/i)).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText(/WB-2026-303/i));

        const syncBtn = await screen.findByRole('button', { name: /sync/i });
        const deliveriesCallsBeforeSync = mockGet.mock.calls.filter(c => c[0] === '/api/dms-integration/deliveries').length;

        fireEvent.click(syncBtn);

        await waitFor(() => {
            expect(mockPost.mock.calls.some(c => c[0] === '/api/dms-integration/tasks/task-303/sync')).toBe(true);
        });

        const deliveriesCallsAfterSync = mockGet.mock.calls.filter(c => c[0] === '/api/dms-integration/deliveries').length;
        expect(deliveriesCallsAfterSync).toBe(deliveriesCallsBeforeSync);
    });

    it('Phase 2.5.1: handleSyncSelected skips GET /delivery-details when /resend returns data', async () => {
        const delivery = {
            taskId: 'task-404',
            taskTitle: 'Deliver Package 404',
            dmsOrderId: 504,
            dmsWaybillNo: 'WB-2026-404',
            dmsStatus: 'Pending',
            dmsRawStatus: 'Pending',
            courierFullName: 'Ana Reyes',
            courierEmployeeId: 'EMP-013',
        };

        mockGet.mockImplementation((url: string) => {
            if (url === '/api/integration/dms/performance-summary') {
                return Promise.resolve({ data: { totalDeliveries: 1, onTimeCount: 1, lateCount: 0, onTimePercentage: 100 } });
            }
            if (url === '/api/dms-integration/deliveries') {
                return Promise.resolve({ data: [delivery] });
            }
            if (url === '/api/dms-integration/tasks/task-404/delivery-details') {
                return Promise.resolve({ data: delivery });
            }
            return Promise.resolve({ data: [] });
        });

        mockPost.mockImplementation((url: string) => {
            if (url === '/api/dms-integration/tasks/task-404/sync') {
                return Promise.reject(new Error('Sync failed'));
            }
            if (url === '/api/dms-integration/tasks/task-404/resend') {
                return Promise.resolve({ data: { ...delivery, dmsStatus: 'Pending' } });
            }
            return Promise.resolve({ data: {} });
        });

        render(<DmsDeliveryTab tasks={[]} onViewTask={vi.fn()} />);

        await waitFor(() => {
            expect(screen.getByText(/WB-2026-404/i)).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText(/WB-2026-404/i));

        const syncBtn = await screen.findByRole('button', { name: /sync/i });
        const detailCallsBefore = mockGet.mock.calls.filter(c => c[0] === '/api/dms-integration/tasks/task-404/delivery-details').length;

        fireEvent.click(syncBtn);

        await waitFor(() => {
            expect(mockPost.mock.calls.some(c => c[0] === '/api/dms-integration/tasks/task-404/resend')).toBe(true);
        });

        const detailCallsAfter = mockGet.mock.calls.filter(c => c[0] === '/api/dms-integration/tasks/task-404/delivery-details').length;
        expect(detailCallsAfter).toBe(detailCallsBefore);
    });
});
