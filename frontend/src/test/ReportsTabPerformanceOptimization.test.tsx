import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ReportsTab } from '../Pages/OpAdmin_Dashboard/OpAdmin_Dashboard';
import api from '../api';

vi.mock('recharts', async () => {
    const actual: any = await vi.importActual('recharts');
    return {
        ...actual,
        ResponsiveContainer: ({ children }: any) => <div className="recharts-responsive-container">{children}</div>,
    };
});

vi.mock('../Pages/OpAdmin_Dashboard/KpiDrillDown', () => ({
    KpiDrillDownView: () => <div data-testid="mock-kpi-drilldown">KPI Drilldown View</div>,
}));

vi.mock('../api', () => ({
    default: {
        get: vi.fn((url: string) => {
            if (url.includes('/api/reports/filter-options')) {
                return Promise.resolve({
                    data: {
                        isSuccess: true,
                        data: {
                            departments: [{ id: 'dept-1', name: 'Logistics' }],
                            employees: [{ id: 'emp-1', name: 'John Doe' }],
                        },
                    },
                });
            }
            if (url.includes('/api/integration/dms/performance-summary')) {
                return Promise.resolve({
                    data: {
                        isSuccess: true,
                        data: {
                            totalDeliveries: 1,
                            onTimeCount: 1,
                            lateCount: 0,
                            onTimePercentage: 100,
                            driverFilter: null,
                            records: [
                                {
                                    waybillNo: 'WB-1001',
                                    driverId: 'DRV-01',
                                    driverName: 'Juan Dela Cruz',
                                    starsTaskId: 'task-guid-42',
                                    isOnTime: true,
                                    completedAt: '2026-11-30T10:00:00Z',
                                },
                            ],
                        },
                    },
                });
            }
            if (url.includes('/api/dms-integration/deliveries')) {
                return Promise.resolve({ data: { isSuccess: true, data: [] } });
            }
            return Promise.resolve({ data: { isSuccess: true, data: {} } });
        }),
        post: vi.fn(() => Promise.resolve({ data: { isSuccess: true, data: {} } })),
    },
}));

describe('ReportsTab Performance Optimization (FE-1)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('does not call DMS endpoints on ReportsTab mount when viewing default KPI Tracking', async () => {
        render(
            <MemoryRouter>
                <ReportsTab
                    tasks={[]}
                    teamMembers={[]}
                    onOpenTaskById={vi.fn()}
                />
            </MemoryRouter>
        );

        await waitFor(() => {
            expect(screen.getByTestId('mock-kpi-drilldown')).toBeInTheDocument();
        });

        const getCalls = (api.get as any).mock.calls.map((c: any[]) => c[0]);
        expect(getCalls.some((u: string) => u.includes('/api/integration/dms/performance-summary'))).toBe(false);
        expect(getCalls.some((u: string) => u.includes('/api/dms-integration/deliveries'))).toBe(false);
    });

    it('lazy-loads DMS performance-summary when switching to Delivery Analytics and skips /deliveries when already enriched', async () => {
        render(
            <MemoryRouter>
                <ReportsTab
                    tasks={[]}
                    teamMembers={[]}
                    onOpenTaskById={vi.fn()}
                />
            </MemoryRouter>
        );

        const deliveryTabBtn = screen.getByRole('button', { name: /Delivery Analytics/i });
        fireEvent.click(deliveryTabBtn);

        await waitFor(() => {
            const getCalls = (api.get as any).mock.calls.map((c: any[]) => c[0]);
            expect(getCalls.some((u: string) => u.includes('/api/integration/dms/performance-summary'))).toBe(true);
        });

        const getCalls = (api.get as any).mock.calls.map((c: any[]) => c[0]);
        expect(getCalls.some((u: string) => u.includes('/api/dms-integration/deliveries'))).toBe(false);
    });
});

describe('ReportsTab Filter Options Deduplication (FE-2)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('skips /api/reports/filter-options when initialDepartments and initialEmployees are provided', async () => {
        render(
            <MemoryRouter>
                <ReportsTab
                    tasks={[]}
                    teamMembers={[{ accountId: 'emp-1', employeeName: 'John Doe' }]}
                    initialDepartments={[{ id: 'dept-1', name: 'Logistics' }]}
                    initialEmployees={[{ id: 'emp-1', name: 'John Doe' }]}
                    onOpenTaskById={vi.fn()}
                />
            </MemoryRouter>
        );

        await waitFor(() => {
            expect(screen.getByTestId('mock-kpi-drilldown')).toBeInTheDocument();
        });

        const getCalls = (api.get as any).mock.calls.map((c: any[]) => c[0]);
        expect(getCalls.filter((u: string) => u.includes('/api/reports/filter-options')).length).toBe(0);
    });
});
