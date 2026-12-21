import api from '../api';

/**
 * Defect #99: POST /api/foms-integration/tasks/{taskId}/collection-outcome completes the STARS task first and then
 * calls FOMS. When only the FOMS call fails, the backend answers with code FOMS_SYNC_FAILED: the outcome IS saved and
 * the task IS Completed, so callers must show it as Completed and offer a retry instead of treating it as unsaved.
 */
export const COLLECTION_OUTCOME_SYNC_FAILED_CODE = 'FOMS_SYNC_FAILED';

export interface CollectionOutcomePayload {
    outcome: string;
    promisedPaymentDate: string | null;
    actionTaken: string;
    notes: string | null;
}

export type CollectionOutcomeResult =
    | { status: 'synced' }
    | { status: 'syncFailed'; message: string }
    | { status: 'error'; message: string };

export const submitCollectionOutcome = async (
    taskId: string,
    payload: CollectionOutcomePayload,
): Promise<CollectionOutcomeResult> => {
    let data: any;
    let fallbackMessage = 'Failed to submit the collection outcome.';
    try {
        const res = await api.post(`/api/foms-integration/tasks/${taskId}/collection-outcome`, payload);
        if (res.data?.isSuccess) return { status: 'synced' };
        data = res.data;
    } catch (err: any) {
        data = err?.response?.data;
        fallbackMessage = err?.message || 'Network error while sending the collection outcome.';
    }
    const message: string = data?.message || fallbackMessage;
    return data?.code === COLLECTION_OUTCOME_SYNC_FAILED_CODE
        ? { status: 'syncFailed', message }
        : { status: 'error', message };
};
