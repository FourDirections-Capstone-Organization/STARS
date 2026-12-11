import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import AIAssignmentView from '../Pages/EmergingTechAI/AIAssignmentView';
import FomsEndorsementPanel from '../components/FomsFinancialMetrics/FomsEndorsementPanel';
import LiquidationCorrectionsView from '../components/LiquidationCorrections/LiquidationCorrectionsView';
import ClientManagementView from '../components/ClientManagement/ClientManagementView';
import PreDeliveryTab from '../components/PreDeliveryTab/PreDeliveryTab';
import api from '../api';

vi.mock('../api', () => ({
    default: {
        get: vi.fn(),
        post: vi.fn(),
        put: vi.fn(),
        delete: vi.fn(),
        upload: vi.fn(),
    },
}));

vi.mock('../components/Toast/Toast', () => ({
    useToast: () => ({
        success: vi.fn(),
        error: vi.fn(),
        warning: vi.fn(),
        info: vi.fn(),
    }),
}));

const mockEmployeesResponse = {
    data: {
        data: [
            {
                id: 'emp-1',
                userId: 'emp-1',
                fullName: 'Juan Dela Cruz',
                employeeNumber: 'EMP-001',
                role: 'Coordinator',
                departmentName: 'Operations',
                departmentId: 'dept-1',
                activeTaskCount: 1,
                availabilityStatus: 'Available',
                isAvailable: true,
            },
        ],
    },
};

describe('Create Task Page Dynamic DMS & FOMS Integrations', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
        (api.get as any).mockImplementation((url: string) => {
            if (url.includes('/api/Task/assignable-users') || url.includes('/api/Employee')) {
                return Promise.resolve(mockEmployeesResponse);
            }
            if (url.includes('/api/Department')) {
                return Promise.resolve({ data: { data: [] } });
            }
            if (url.includes('/api/Team')) {
                return Promise.resolve({ data: { data: [] } });
            }
            if (url.includes('/api/foms-integration/endorsements')) {
                return Promise.resolve({
                    data: {
                        isSuccess: true,
                        data: [
                            {
                                id: 'end-1',
                                taskId: 'live-endorse-1',
                                taskNumber: 'END-001',
                                invoiceNumber: 'INV-2026-001',
                                clientName: 'Acme Corp',
                                clientAddress: '123 Makati Ave',
                                clientContactPerson: 'Maria Santos',
                                clientContactNumber: '09171234567',
                                clientEmail: 'maria@acme.com',
                                invoiceAmount: 50000,
                                endorsementStatus: 'PendingEndorsement',
                                fomsSyncStatus: 'Pending',
                            },
                        ],
                    },
                });
            }
            if (url.includes('/api/foms-integration/liquidation')) {
                return Promise.resolve({
                    data: {
                        isSuccess: true,
                        data: [
                            {
                                id: 'liq-1',
                                taskId: 'live-liq-1',
                                taskNumber: 'LIQ-001',
                                requestId: 'REQ-2026-01',
                                requester: 'Pedro Reyes',
                                requesterEmployeeId: 'EMP-102',
                                liquidationStatus: 'For Correction',
                                correctionReason: 'Missing OR attachment',
                                amount: 4500,
                                fomsSyncStatus: 'Pending',
                            },
                        ],
                    },
                });
            }
            if (url.includes('/api/foms-integration/clients')) {
                return Promise.resolve({
                    data: {
                        data: [
                            {
                                id: 'c-1',
                                clientAccountId: 'CLI-100',
                                clientName: 'Globex Logistics',
                                status: 'Active',
                                contactPerson: 'Anna Lee',
                                contactNumber: '09181112222',
                                email: 'anna@globex.com',
                                lastSyncedAt: new Date().toISOString(),
                            },
                        ],
                    },
                });
            }
            if (url.includes('/api/dms-integration')) {
                return Promise.resolve({
                    data: {
                        data: [
                            {
                                orderId: 'ORD-99',
                                waybillNo: 'WB-2026-099',
                                recipientName: 'Carlos Mendoza',
                                recipientContact: '09179998888',
                                recipientAddress: '45 BGC Taguig',
                                area: 'Taguig',
                                packageDescription: 'Signed Contract Folder',
                                priority: 'High',
                                status: 'Pending',
                            },
                        ],
                    },
                });
            }
            return Promise.resolve({ data: { data: [] } });
        });
    });

    it('renders DMS Pre-Delivery integration view without FOMS sections', async () => {
        render(
            <AIAssignmentView
                initialIntegration={{
                    source: 'dms_pre_delivery',
                    order: {
                        orderId: 'ORD-99',
                        waybillNo: 'WB-2026-099',
                        recipientName: 'Carlos Mendoza',
                        recipientContact: '09179998888',
                        recipientAddress: '45 BGC Taguig',
                        area: 'Taguig',
                        packageDescription: 'Signed Contract Folder',
                        priority: 'High',
                        status: 'Pending',
                        taskType: 'Document Delivery',
                        packageType: 'Pouch',
                        weight: 1.5,
                        itemCount: 2,
                    },
                }}
            />
        );

        expect(await screen.findByTestId('create-task-integration-banner')).toHaveTextContent('DMS Pre-Delivery Integration — Waybill WB-2026-099');
        expect(screen.getByTestId('dms-integration-section')).toBeInTheDocument();
        expect(screen.getByDisplayValue('WB-2026-099')).toBeInTheDocument();
        expect(screen.queryByText('DMS Order ID')).not.toBeInTheDocument();
        expect(screen.queryByDisplayValue('ORD-99')).not.toBeInTheDocument();
        expect(screen.getByTestId('dms-status-pill')).toBeInTheDocument();
        expect(screen.getByDisplayValue('Carlos Mendoza')).toBeInTheDocument();
        expect(screen.queryByTestId('foms-endorsement-integration-section')).not.toBeInTheDocument();
        expect(screen.queryByTestId('foms-liquidation-integration-section')).not.toBeInTheDocument();
        expect(screen.queryByTestId('foms-client-integration-section')).not.toBeInTheDocument();
    });

    it('renders FOMS Endorsement integration view without DMS delivery section', async () => {
        render(
            <AIAssignmentView
                initialIntegration={{
                    source: 'foms_endorsement',
                    item: {
                        id: 'end-1',
                        taskId: 'live-endorse-1',
                        taskNumber: 'END-001',
                        invoiceNumber: 'INV-2026-001',
                        clientName: 'Acme Corp',
                        clientAddress: '123 Makati Ave',
                        clientContactPerson: 'Maria Santos',
                        clientContactNumber: '09171234567',
                        clientEmail: 'maria@acme.com',
                        invoiceAmount: 50000,
                        endorsementStatus: 'PendingEndorsement',
                        fomsSyncStatus: 'Pending',
                    },
                }}
            />
        );

        expect(await screen.findByTestId('create-task-integration-banner')).toHaveTextContent('FOMS Invoice Endorsement Integration — INV-2026-001');
        expect(screen.getByTestId('foms-endorsement-integration-section')).toBeInTheDocument();
        expect(screen.getByDisplayValue('INV-2026-001')).toBeInTheDocument();
        expect(screen.getByDisplayValue('Acme Corp')).toBeInTheDocument();
        expect(screen.getByDisplayValue('Maria Santos')).toBeInTheDocument();
        expect(screen.queryByTestId('dms-integration-section')).not.toBeInTheDocument();
    });

    it('renders FOMS Liquidation integration view without DMS delivery section', async () => {
        render(
            <AIAssignmentView
                initialIntegration={{
                    source: 'foms_liquidation',
                    item: {
                        id: 'liq-1',
                        taskId: 'live-liq-1',
                        taskNumber: 'LIQ-001',
                        requestId: 'REQ-2026-01',
                        requester: 'Pedro Reyes',
                        requesterEmployeeId: 'EMP-102',
                        liquidationStatus: 'For Correction',
                        correctionReason: 'Missing OR attachment',
                        amount: 4500,
                        fomsSyncStatus: 'Pending',
                    },
                }}
            />
        );

        expect(await screen.findByTestId('create-task-integration-banner')).toHaveTextContent('FOMS Liquidation Correction Integration — REQ-2026-01');
        expect(screen.getByTestId('foms-liquidation-integration-section')).toBeInTheDocument();
        expect(screen.queryByText('Voucher / Trip Ref')).not.toBeInTheDocument();
        expect(screen.getAllByDisplayValue('REQ-2026-01').length).toBeGreaterThanOrEqual(1);
        expect(screen.getAllByDisplayValue('Missing OR attachment').length).toBeGreaterThanOrEqual(1);
        expect(screen.queryByTestId('dms-integration-section')).not.toBeInTheDocument();
    });

    it('renders FOMS Collection Details card and keeps Description concise without DMS delivery section', async () => {
        render(
            <AIAssignmentView
                initialIntegration={{
                    source: 'foms_collection',
                    item: {
                        id: 'col-1',
                        invoiceNumber: 'INV-2026-099',
                        clientAccountId: 'CLI-009',
                        clientName: 'Beta Logistics',
                        clientContactPerson: 'Juan Dela Cruz',
                        clientContactNumber: '09171234567',
                        clientEmail: 'ap@betalogistics.ph',
                        clientAddress: 'Makati City',
                        amountDue: 12500,
                        dueDate: '2026-12-01T00:00:00Z',
                        daysOverdue: 10,
                        agingStatus: '1-30',
                        alertTimestamp: '2026-12-11T00:00:00Z',
                        remarks: 'Follow up with AP team',
                    },
                }}
            />
        );

        expect(await screen.findByTestId('create-task-integration-banner')).toHaveTextContent('FOMS Collection Alert Integration — INV-2026-099');
        const collectionCard = screen.getByTestId('foms-collection-integration-section');
        expect(collectionCard).toBeInTheDocument();
        expect(collectionCard).toHaveTextContent('FOMS Collection Details');
        expect(screen.getByDisplayValue('INV-2026-099')).toBeInTheDocument();
        expect(screen.getByDisplayValue('CLI-009 (Beta Logistics)')).toBeInTheDocument();
        expect(screen.getByDisplayValue('₱12,500.00')).toBeInTheDocument();
        expect(screen.getByDisplayValue('Follow up with AP team')).toBeInTheDocument();

        const descField = screen.getByDisplayValue(/Manual collection follow-up review from FOMS overdue invoice INV-2026-099/i);
        expect(descField).toBeInTheDocument();
        expect((descField as HTMLTextAreaElement).value).not.toContain('Amount Due:');
        expect((descField as HTMLTextAreaElement).value).not.toContain('Client Account:');
        expect(screen.queryByTestId('dms-integration-section')).not.toBeInTheDocument();
        expect(screen.queryByText('Assignment Summary')).not.toBeInTheDocument();
    });

    it('renders FOMS Client Account integration view and blocks inactive client accounts', async () => {
        render(
            <AIAssignmentView
                initialIntegration={{
                    source: 'foms_client',
                    client: {
                        id: 'c-2',
                        clientAccountId: 'CLI-INACTIVE',
                        clientName: 'Inactive Co',
                        status: 'Inactive',
                        lastSyncedAt: new Date().toISOString(),
                    },
                    availableClients: [
                        {
                            id: 'c-2',
                            clientAccountId: 'CLI-INACTIVE',
                            clientName: 'Inactive Co',
                            status: 'Inactive',
                            lastSyncedAt: new Date().toISOString(),
                        },
                    ],
                }}
            />
        );

        expect(await screen.findByTestId('foms-client-integration-section')).toBeInTheDocument();
        expect(screen.getByTestId('client-inactive-error')).toBeInTheDocument();
        expect(screen.queryByTestId('dms-integration-section')).not.toBeInTheDocument();
    });

    it('navigates to Create Task page instead of opening modal when onNavigateToCreateTask is wired in FomsEndorsementPanel, LiquidationCorrectionsView, ClientManagementView, and PreDeliveryTab', async () => {
        const onNavigate = vi.fn();

        const { unmount: u1 } = render(<FomsEndorsementPanel onNavigateToCreateTask={onNavigate} />);
        const endorseBtn = await screen.findByRole('button', { name: /^Create Task$/i });
        fireEvent.click(endorseBtn);
        expect(onNavigate).toHaveBeenCalledWith(expect.objectContaining({ source: 'foms_endorsement' }));
        u1();

        onNavigate.mockClear();
        const { unmount: u2 } = render(<LiquidationCorrectionsView showHeader={false} onNavigateToCreateTask={onNavigate} />);
        const liqBtn = await screen.findByText('Create Task');
        fireEvent.click(liqBtn);
        expect(onNavigate).toHaveBeenCalledWith(expect.objectContaining({ source: 'foms_liquidation' }));
        u2();

        onNavigate.mockClear();
        const { unmount: u3 } = render(<ClientManagementView showHeader={false} onNavigateToCreateTask={onNavigate} />);
        const actionsBtn = await screen.findByTitle('Actions');
        fireEvent.click(actionsBtn);
        const clientBtn = await screen.findByText('New Task');
        fireEvent.click(clientBtn);
        expect(onNavigate).toHaveBeenCalledWith(expect.objectContaining({ source: 'foms_client' }));
        u3();

        onNavigate.mockClear();
        const onOrderCreate = vi.fn();
        render(<PreDeliveryTab tasks={[]} onCreateTaskForOrder={onOrderCreate} />);
        const dmsBtn = await screen.findByText('Create Task');
        fireEvent.click(dmsBtn);
        await waitFor(() => expect(onOrderCreate).toHaveBeenCalled());
    });
});
