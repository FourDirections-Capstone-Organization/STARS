import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useRef, useState } from 'react';

type TaskStatus = 'assigned' | 'in-progress' | 'pending-review' | 'done' | 'completed' | 'overdue' | 'on-hold' | 'pending';

interface TaskItem {
    id: string;
    name: string;
    status: TaskStatus;
    progress: number;
    remarks: string;
}

const STATUS_TO_BACKEND: Record<string, number> = {
    assigned: 0,
    'in-progress': 1,
    'pending-review': 2,
    done: 2,
    completed: 3,
};

function useBoardOptimisticMove(
    initialTasks: TaskItem[],
    apiPatch: (url: string, body: any) => Promise<any>,
    toastSuccess: (msg: string) => void,
    toastError: (msg: string) => void,
) {
    const [tasks, setTasks] = useState<TaskItem[]>(initialTasks);
    const pendingMoveIdsRef = useRef<Set<string>>(new Set());

    const handleSaveProgress = async (
        id: string,
        status: TaskStatus,
        progress: number,
        remarks: string,
    ): Promise<void> => {
        const task = tasks.find(t => t.id === id);
        const currentTaskStatus = task ? (task.status === 'overdue' ? 'in-progress' : task.status) : 'in-progress';
        const newStatus = STATUS_TO_BACKEND[status] ?? 1;
        const currentBackendStatus = STATUS_TO_BACKEND[currentTaskStatus] ?? 0;
        const finalProgress = status === 'done' || status === 'completed' || status === 'pending-review' ? 100 : progress;
        const isStatusChanging = status !== currentTaskStatus && newStatus !== currentBackendStatus;

        const previousTask = task ? { ...task } : null;

        setTasks(ts =>
            ts.map(t =>
                t.id === id
                    ? {
                          ...t,
                          status: status === 'overdue' ? 'in-progress' : status,
                          progress: finalProgress,
                          remarks: remarks.trim() || t.remarks,
                      }
                    : t,
            ),
        );

        try {
            if (isStatusChanging) {
                await apiPatch(`/api/Task/${id}/status`, {
                    newStatus,
                    progressNotes: remarks.trim() || undefined,
                    completionPercentage: finalProgress,
                });
            } else {
                await apiPatch(`/api/Task/${id}/progress`, { completionPercentage: finalProgress });
            }
        } catch (err: any) {
            if (previousTask) {
                setTasks(ts => ts.map(t => (t.id === id ? previousTask : t)));
            }
            const msg = err?.response?.data?.message || err?.response?.data?.Message || 'Failed to update task progress.';
            throw new Error(msg);
        }
    };

    const handleKanbanMove = async (taskId: string, targetCol: 'todo' | 'in-progress' | 'done') => {
        if (pendingMoveIdsRef.current.has(taskId)) return;
        const task = tasks.find(t => t.id === taskId);
        if (!task) return;

        if (targetCol === 'in-progress') {
            pendingMoveIdsRef.current.add(taskId);
            try {
                const initialProgress = task.progress > 0 ? task.progress : 25;
                await handleSaveProgress(task.id, 'in-progress', initialProgress, task.remarks || '');
                toastSuccess(`Task "${task.name}" moved to In Progress.`);
            } catch (err: any) {
                toastError(err.message || 'Failed to update task status.');
            } finally {
                pendingMoveIdsRef.current.delete(taskId);
            }
        }
    };

    return { tasks, handleKanbanMove };
}

describe('Employee Board Optimistic Update & Single-Request Drop (Step 5)', () => {
    const baseTask: TaskItem = {
        id: 'task-1',
        name: 'Prepare Report',
        status: 'assigned',
        progress: 0,
        remarks: '',
    };

    let apiPatch: ReturnType<typeof vi.fn>;
    let toastSuccess: ReturnType<typeof vi.fn>;
    let toastError: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        apiPatch = vi.fn();
        toastSuccess = vi.fn();
        toastError = vi.fn();
    });

    it('sends only 1 PATCH /api/Task/{id}/status call with completionPercentage and 0 calls to /progress', async () => {
        apiPatch.mockResolvedValueOnce({ data: {} });
        const { result } = renderHook(() =>
            useBoardOptimisticMove([baseTask], apiPatch, toastSuccess, toastError),
        );

        await act(async () => {
            await result.current.handleKanbanMove('task-1', 'in-progress');
        });

        expect(apiPatch).toHaveBeenCalledTimes(1);
        expect(apiPatch).toHaveBeenCalledWith('/api/Task/task-1/status', {
            newStatus: 1,
            progressNotes: undefined,
            completionPercentage: 25,
        });
        expect(toastSuccess).toHaveBeenCalledTimes(1);
    });

    it('moves the card optimistically before the API promise resolves', async () => {
        let resolvePatch!: (val: any) => void;
        apiPatch.mockImplementationOnce(
            () =>
                new Promise(resolve => {
                    resolvePatch = resolve;
                }),
        );

        const { result } = renderHook(() =>
            useBoardOptimisticMove([baseTask], apiPatch, toastSuccess, toastError),
        );

        let movePromise!: Promise<void>;
        act(() => {
            movePromise = result.current.handleKanbanMove('task-1', 'in-progress');
        });

        // Immediately updated before API resolves
        expect(result.current.tasks[0].status).toBe('in-progress');
        expect(result.current.tasks[0].progress).toBe(25);

        await act(async () => {
            resolvePatch({ data: {} });
            await movePromise;
        });
    });

    it('rolls back to the original column and shows an error toast if the API rejects', async () => {
        apiPatch.mockRejectedValueOnce({
            response: { data: { message: 'Network error' } },
        });

        const { result } = renderHook(() =>
            useBoardOptimisticMove([baseTask], apiPatch, toastSuccess, toastError),
        );

        await act(async () => {
            await result.current.handleKanbanMove('task-1', 'in-progress');
        });

        expect(result.current.tasks[0].status).toBe('assigned');
        expect(result.current.tasks[0].progress).toBe(0);
        expect(toastError).toHaveBeenCalledWith('Network error');
    });
});
