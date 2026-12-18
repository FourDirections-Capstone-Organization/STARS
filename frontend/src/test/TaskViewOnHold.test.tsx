import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import TaskView, { TaskViewTask } from '../components/TaskView/TaskView';
import api from '../api';

const mockToastSuccess = vi.fn();
const mockToastError = vi.fn();

vi.mock('../api', () => ({
    default: {
        get: vi.fn().mockResolvedValue({ data: { isSuccess: true, data: null } }),
        put: vi.fn().mockResolvedValue({ data: { isSuccess: true } }),
        patch: vi.fn().mockResolvedValue({ data: { isSuccess: true } }),
        post: vi.fn().mockResolvedValue({ data: { isSuccess: true } }),
    },
}));

vi.mock('../components/Toast/Toast', () => ({
    useToast: () => ({
        success: mockToastSuccess,
        error: mockToastError,
        warning: vi.fn(),
        info: vi.fn(),
    }),
}));

vi.mock('../components/Auth/authRedirect', () => ({
    getTabAuthItem: (key: string) => {
        if (key === 'userRole') return 'Coordinator';
        if (key === 'employeeName') return 'Test Coordinator';
        if (key === 'employeeId') return 'coord-1';
        return null;
    },
}));

const makeTask = (overrides: Partial<TaskViewTask> = {}): TaskViewTask => ({
    taskId: 'task-hold-1',
    taskTitle: 'Test Task for Hold',
    taskDescription: 'Testing on-hold workflow',
    priority: 'Medium',
    dueAt: new Date(Date.now() + 86400000).toISOString(),
    taskStatus: 'In Progress',
    assignedEmployee: 'John Doe',
    createdByEmployee: 'Test Coordinator',
    assignedTo: 'emp-1',
    createdAt: new Date().toISOString(),
    ...overrides,
});

describe('TaskView - Place On Hold', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('shows Hold button for Not Started, In Progress, and overdue In Progress tasks, and hides it for Done/Pending Review', () => {
        const { unmount } = render(<TaskView task={makeTask({ taskStatus: 'Not Started' })} />);
        expect(screen.getByRole('button', { name: /hold/i })).toBeInTheDocument();
        unmount();

        const { unmount: unmount2 } = render(
            <TaskView task={makeTask({ taskStatus: 'In Progress', dueAt: new Date(Date.now() - 86400000).toISOString() })} />
        );
        expect(screen.getByRole('button', { name: /hold/i })).toBeInTheDocument();
        unmount2();

        render(<TaskView task={makeTask({ taskStatus: 'Done/Pending Review' })} />);
        expect(screen.queryByRole('button', { name: /^hold$/i })).not.toBeInTheDocument();
    });

    it('places task on hold and notifies parent and toast on success', async () => {
        const onUpdate = vi.fn();
        render(<TaskView task={makeTask()} onUpdate={onUpdate} />);

        fireEvent.click(screen.getByRole('button', { name: /hold/i }));
        const textarea = screen.getByPlaceholderText(/reason for holding this task/i);
        fireEvent.change(textarea, { target: { value: 'Waiting for client documents' } });
        fireEvent.click(screen.getByRole('button', { name: /place on hold/i }));

        await waitFor(() => {
            expect(api.patch).toHaveBeenCalledWith('/api/Task/task-hold-1/hold', {
                holdReason: 'Waiting for client documents',
            });
        });

        expect(mockToastSuccess).toHaveBeenCalledWith('Task placed on hold.');
        expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ taskId: 'task-hold-1', taskStatus: 'On Hold' }));
    });

    it('displays error message in modal and toast when placing on hold fails', async () => {
        vi.mocked(api.patch).mockRejectedValueOnce({
            response: { data: { message: 'Only tasks in Not Started or In Progress status can be placed on hold' } },
        });

        render(<TaskView task={makeTask()} />);

        fireEvent.click(screen.getByRole('button', { name: /hold/i }));
        fireEvent.change(screen.getByPlaceholderText(/reason for holding this task/i), {
            target: { value: 'Blocked externally' },
        });
        fireEvent.click(screen.getByRole('button', { name: /place on hold/i }));

        await waitFor(() => {
            expect(screen.getByRole('alert')).toHaveTextContent(
                'Only tasks in Not Started or In Progress status can be placed on hold'
            );
        });
        expect(mockToastError).toHaveBeenCalledWith(
            'Only tasks in Not Started or In Progress status can be placed on hold'
        );
    });
});
