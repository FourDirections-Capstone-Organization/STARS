import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockPatch = vi.hoisted(() => vi.fn());

vi.mock('../api', () => ({
    default: {
        get: vi.fn(),
        post: vi.fn(),
        put: vi.fn(),
        patch: mockPatch,
        delete: vi.fn(),
        upload: vi.fn(),
        uploadPut: vi.fn(),
    },
}));

import { archiveManagerTasks } from '../Pages/SystemAdmin_Dashboard/SystemAdmin_Dashboard';

describe('archiveManagerTasks', () => {
    beforeEach(() => {
        mockPatch.mockReset();
    });

    it('calls PATCH /api/Task/{id}/cancel with confirmation payload so tasks persist in the Bin', async () => {
        mockPatch.mockResolvedValueOnce({ data: { isSuccess: true } });

        const result = await archiveManagerTasks(['task-123']);

        expect(mockPatch).toHaveBeenCalledTimes(1);
        expect(mockPatch).toHaveBeenCalledWith('/api/Task/task-123/cancel', {
            cancellationReason: 'Archived by manager',
            isConfirmed: true,
        });
        expect(result).toEqual({ archivedIds: ['task-123'], errors: [] });
    });

    it('reports backend errors instead of silently succeeding when archive fails', async () => {
        mockPatch.mockRejectedValueOnce({
            response: { data: { message: 'Completed tasks cannot be cancelled' } },
        });

        const result = await archiveManagerTasks(['task-done']);

        expect(result.archivedIds).toEqual([]);
        expect(result.errors).toEqual(['Completed tasks cannot be cancelled']);
    });

    it('treats HTTP 200 with isSuccess: false as a failure', async () => {
        mockPatch.mockResolvedValueOnce({
            data: { isSuccess: false, message: 'Task is already cancelled' },
        });

        const result = await archiveManagerTasks(['task-cancelled']);

        expect(result.archivedIds).toEqual([]);
        expect(result.errors).toEqual(['Task is already cancelled']);
    });

    it('separates succeeded and failed ids in a multi-task archive batch', async () => {
        mockPatch
            .mockResolvedValueOnce({ data: { isSuccess: true } })
            .mockRejectedValueOnce({
                response: { data: { message: 'Task not found' } },
            });

        const result = await archiveManagerTasks(['task-1', 'task-2']);

        expect(result.archivedIds).toEqual(['task-1']);
        expect(result.errors).toEqual(['Task not found']);
    });
});
