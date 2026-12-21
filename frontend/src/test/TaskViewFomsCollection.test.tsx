import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import TaskView, { TaskViewTask } from '../components/TaskView/TaskView';
import api from '../api';

// Mock api
vi.mock('../api', () => ({
    default: {
        get: vi.fn().mockResolvedValue({ data: { isSuccess: true, data: null } }),
        put: vi.fn().mockResolvedValue({ data: { isSuccess: true } }),
        post: vi.fn().mockResolvedValue({ data: { isSuccess: true } }),
    },
}));

// Mock Toast
const mockToastSuccess = vi.fn();
const mockToastError = vi.fn();
vi.mock('../components/Toast/Toast', () => ({
    useToast: () => ({
        success: mockToastSuccess,
        error: mockToastError,
        info: vi.fn(),
    }),
}));

describe('TaskView - FOMS Collection Follow-up (Integration 3)', () => {
    const regularTask: TaskViewTask = {
        taskId: 'reg-01',
        taskTitle: 'Standard Courier Dispatch to Warehouse',
        taskDescription: 'Deliver goods to Northern branch warehouse.',
        priority: 'Medium',
        dueAt: new Date(Date.now() + 86400000).toISOString(),
        taskStatus: 'In Progress',
        assignedEmployee: 'John Doe',
        createdByEmployee: 'Admin User',
        assignedTo: 'John Doe',
        createdAt: new Date().toISOString(),
    };

    const collectionTask: TaskViewTask = {
        taskId: 'col-01',
        taskTitle: '[Collection Follow-up] Invoice INV-2026-9481 - Trans-Pacific Express Cargo',
        taskDescription:
            'Automated collection follow-up routed from FOMS.\n' +
            'Invoice: INV-2026-9481\n' +
            'Amount Due: ₱145,000.00\n' +
            'Aging: 31-60 (35 days overdue)\n' +
            'Due Date: 2026-09-14\n' +
            'Client Account: CLI-TRANSPAC-02 (Trans-Pacific Express Cargo)\n' +
            'Contact: Mr. Victor Ramos (09201234567)\n' +
            'Email: victor.ramos@transpacific.com\n' +
            'Address: Km 18, West Service Road, Parañaque City\n' +
            'Remarks: Account severely overdue (35 days). Immediate field collection routing required.',
        priority: 'Urgent',
        dueAt: new Date(Date.now() + 86400000).toISOString(),
        taskStatus: 'In Progress',
        assignedEmployee: 'Jane Coordinator',
        createdByEmployee: 'FOMS System Webhook',
        assignedTo: 'Jane Coordinator',
        createdAt: new Date().toISOString(),
        assignees: [
            {
                fullName: 'Jane Coordinator',
                completionPercentage: 20,
            },
        ],
    };

    it('does not render FOMS Collection section for regular tasks', () => {
        render(<TaskView task={regularTask} />);

        expect(screen.queryByText(/FOMS Automated Collection & Workload Graph Routing/i)).not.toBeInTheDocument();
    });

    it('renders the FOMS Collection section with parsed details and Graph Routing info', () => {
        render(<TaskView task={collectionTask} />);

        // Section header
        expect(screen.getByText('FOMS Automated Collection & Workload Graph Routing')).toBeInTheDocument();
        expect(screen.getByText(/Graph Routed to Optimal Coordinator/i)).toBeInTheDocument();

        // Overdue stats banner
        expect(screen.getByText('OUTSTANDING AMOUNT')).toBeInTheDocument();
        expect(screen.getByText('₱145,000.00')).toBeInTheDocument();
        expect(screen.getByText('INV-2026-9481')).toBeInTheDocument();
        expect(screen.getAllByText(/31-60 \(35 days overdue\)/i).length).toBeGreaterThanOrEqual(1);
        expect(screen.getByText('2026-09-14')).toBeInTheDocument();

        // Routing card & Assignee
        expect(screen.getByText('GRAPH ROUTING ENGINE ASSIGNMENT')).toBeInTheDocument();
        expect(screen.getAllByText(/assigned to/i).length).toBeGreaterThanOrEqual(1);
        expect(screen.getAllByText(/Jane Coordinator/i).length).toBeGreaterThanOrEqual(1);

        // Debtor grid
        expect(screen.getByText('Trans-Pacific Express Cargo')).toBeInTheDocument();
        expect(screen.getByText('Mr. Victor Ramos')).toBeInTheDocument();
        expect(screen.getByText('09201234567')).toBeInTheDocument();
        expect(screen.getByText('victor.ramos@transpacific.com')).toBeInTheDocument();
        expect(screen.getByText('Km 18, West Service Road, Parañaque City')).toBeInTheDocument();

        // Quick action buttons
        expect(screen.getByRole('button', { name: /log call attempt/i })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /promised payment/i })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /mark settled/i })).toBeInTheDocument();
    });

    // Defect #99: the quick actions open the real Collection Outcome modal (which sends the outcome to FOMS)
    // instead of showing a success toast that never reached FOMS.
    it('opens the Collection Outcome modal pre-filled when Coordinator clicks collection quick action buttons', () => {
        mockToastSuccess.mockClear();
        const { unmount } = render(<TaskView task={collectionTask} />);

        fireEvent.click(screen.getByRole('button', { name: /log call attempt/i }));
        expect(screen.getByTestId('tv-collection-outcome-modal')).toBeInTheDocument();
        expect(screen.getByTestId('tv-outcome-type-select')).toHaveValue('Unreachable');
        unmount();

        render(<TaskView task={collectionTask} />);
        fireEvent.click(screen.getByRole('button', { name: /promised payment/i }));
        expect(screen.getByTestId('tv-outcome-type-select')).toHaveValue('Promised to Pay');
        expect(screen.getByTestId('tv-promised-date-input')).not.toHaveValue('');
        expect(screen.getByRole('option', { name: 'Settled' })).toBeInTheDocument();

        expect(mockToastSuccess).not.toHaveBeenCalled();
    });

    // Defect #99: Mark Settled sends the real outcome to STARS / FOMS and moves the task to Completed.
    it('sends a Settled collection outcome and completes the task when Mark Settled succeeds', async () => {
        mockToastSuccess.mockClear();
        mockToastError.mockClear();
        const post = api.post as any;
        post.mockReset();
        post.mockResolvedValueOnce({ data: { isSuccess: true } });
        const onUpdate = vi.fn();

        render(<TaskView task={collectionTask} onUpdate={onUpdate} />);
        fireEvent.click(screen.getByRole('button', { name: /mark settled/i }));

        await waitFor(() => expect(mockToastSuccess).toHaveBeenCalledWith('Invoice INV-2026-9481 marked as settled and sent to FOMS.'));
        expect(post).toHaveBeenCalledTimes(1);
        expect(post).toHaveBeenCalledWith('/api/foms-integration/tasks/col-01/collection-outcome', {
            outcome: 'Settled',
            promisedPaymentDate: null,
            actionTaken: 'Settlement Confirmed',
            notes: 'Marked as settled in STARS.',
        });
        expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ taskId: 'col-01', taskStatus: 'Completed' }));
        expect(mockToastError).not.toHaveBeenCalled();
        expect(screen.queryByRole('button', { name: /mark settled/i })).not.toBeInTheDocument();
        expect(screen.queryByTestId('tv-retry-collection-sync-btn')).not.toBeInTheDocument();
        expect(screen.getByTestId('foms-followup-concluded-note')).toBeInTheDocument();
    });

    // Defect #99: when STARS saved the outcome but the FOMS callback failed, the task shows as Completed with a retry,
    // instead of looking unsaved until the page is refreshed.
    it('shows Completed with Retry Sync to FOMS when Mark Settled is saved in STARS but FOMS sync fails', async () => {
        mockToastSuccess.mockClear();
        mockToastError.mockClear();
        const post = api.post as any;
        post.mockReset();
        post.mockRejectedValueOnce({
            response: { status: 400, data: { isSuccess: false, code: 'FOMS_SYNC_FAILED', message: 'FOMS returned HTTP 500: boom' } },
        });
        post.mockResolvedValueOnce({ data: { isSuccess: true } });

        render(<TaskView task={collectionTask} />);
        fireEvent.click(screen.getByRole('button', { name: /mark settled/i }));

        const retryBtn = await screen.findByTestId('tv-retry-collection-sync-btn');
        expect(post).toHaveBeenCalledWith('/api/foms-integration/tasks/col-01/collection-outcome', expect.objectContaining({ outcome: 'Settled' }));
        expect(mockToastError).toHaveBeenCalledWith(expect.stringContaining('FOMS did not receive it'));
        expect(mockToastSuccess).not.toHaveBeenCalled();
        expect(screen.queryByRole('button', { name: /mark settled/i })).not.toBeInTheDocument();

        fireEvent.click(retryBtn);

        await waitFor(() => expect(mockToastSuccess).toHaveBeenCalledWith('Collection outcome synced to FOMS.'));
        expect(post).toHaveBeenCalledTimes(2);
        expect(post.mock.calls[1][1]).toEqual(post.mock.calls[0][1]);
        expect(screen.queryByTestId('tv-retry-collection-sync-btn')).not.toBeInTheDocument();
        expect(screen.getByTestId('foms-followup-concluded-note')).toBeInTheDocument();
    });

    it('offers Retry Sync to FOMS after a refresh when the stored sync status is Failed', async () => {
        mockToastSuccess.mockClear();
        const get = api.get as any;
        const post = api.post as any;
        post.mockReset();
        post.mockResolvedValueOnce({ data: { isSuccess: true } });
        get.mockImplementation((url: string) => Promise.resolve(url.endsWith('/collection-sync')
            ? {
                data: {
                    isSuccess: true,
                    data: {
                        fomsSyncStatus: 'Failed',
                        lastSyncError: 'FOMS returned HTTP 503: down',
                        outcome: 'Settled',
                        actionTaken: 'Settlement Confirmed',
                        promisedPaymentDate: null,
                        outcomeNotes: 'Marked as settled in STARS.',
                    },
                },
            }
            : { data: { isSuccess: true, data: null } }));

        try {
            render(<TaskView task={{ ...collectionTask, taskStatus: 'Completed' }} />);

            const retryBtn = await screen.findByTestId('tv-retry-collection-sync-btn');
            expect(get).toHaveBeenCalledWith('/api/foms-integration/tasks/col-01/collection-sync');

            fireEvent.click(retryBtn);
            await waitFor(() => expect(mockToastSuccess).toHaveBeenCalledWith('Collection outcome synced to FOMS.'));
            expect(post).toHaveBeenCalledWith('/api/foms-integration/tasks/col-01/collection-outcome', {
                outcome: 'Settled',
                promisedPaymentDate: null,
                actionTaken: 'Settlement Confirmed',
                notes: 'Marked as settled in STARS.',
            });
            expect(screen.queryByTestId('tv-retry-collection-sync-btn')).not.toBeInTheDocument();
        } finally {
            get.mockImplementation(() => Promise.resolve({ data: { isSuccess: true, data: null } }));
        }
    });

    it('keeps the task open and shows the error when Mark Settled is not saved at all', async () => {
        mockToastSuccess.mockClear();
        mockToastError.mockClear();
        const post = api.post as any;
        post.mockReset();
        post.mockRejectedValueOnce({ response: { status: 400, data: { isSuccess: false, message: 'Task not found' } } });

        render(<TaskView task={collectionTask} />);
        fireEvent.click(screen.getByRole('button', { name: /mark settled/i }));

        await waitFor(() => expect(mockToastError).toHaveBeenCalledWith('Task not found'));
        expect(screen.getByRole('button', { name: /mark settled/i })).toBeInTheDocument();
        expect(screen.queryByTestId('tv-retry-collection-sync-btn')).not.toBeInTheDocument();
    });
});
