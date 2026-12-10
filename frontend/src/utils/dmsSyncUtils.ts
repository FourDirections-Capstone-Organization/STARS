import api from '../api';

const STORAGE_KEY = 'stars_created_dms_orders';

export const getCreatedDmsOrderKeys = (): Set<string> => {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        const arr = raw ? JSON.parse(raw) : [];
        // Normalize so keys written elsewhere with original casing still match lowercase waybill lookups
        return new Set(Array.isArray(arr) ? arr.map((k: unknown) => String(k).trim().toLowerCase()) : []);
    } catch {
        return new Set();
    }
};

// Waybill is authoritative: DMS order IDs are reused after a reseed, so the bare orderId
// is only stored when the order has no waybill.
export const recordCreatedDmsOrder = (orderId?: number | string, waybillNo?: string): void => {
    try {
        const set = getCreatedDmsOrderKeys();
        if (waybillNo && waybillNo.trim()) {
            set.add(waybillNo.trim().toLowerCase());
        } else if (orderId && String(orderId) !== '0') {
            set.add(String(orderId));
        }
        localStorage.setItem(STORAGE_KEY, JSON.stringify(Array.from(set)));
    } catch {
        // Storage access fallback
    }
};

/**
 * Synchronizes delivery status when a STARS validation task is completed.
 * 1. Best-effort triggers /resend (if still Pending/unsynced) so DMS receives the completed task payload
 *    even when completed via status transition rather than /review.
 * 2. Updates delivery-details with dmsStatus = 'Pending for Delivery' if DMS status is still Pending / Pending Approval,
 *    ensuring STARS accurately reflects that the order is awaiting courier delivery in DMS instead of prematurely 'Delivered'.
 */
export const syncDmsTaskCompleted = async (taskId: string): Promise<void> => {
    if (!taskId) return;
    try {
        const res = await api.get<any>(`/api/dms-integration/tasks/${taskId}/delivery-details`);
        let data = res?.data?.data ?? res?.data;
        if (!data || (!data.recipientName && !data.dmsWaybillNo && !data.dmsOrderId)) {
            return;
        }

        if (data.dmsOrderId || data.dmsWaybillNo) {
            recordCreatedDmsOrder(data.dmsOrderId, data.dmsWaybillNo);
        }

        const currentStatus = String(data.dmsStatus || '').toLowerCase();
        const isAlreadyFinalOrTransit =
            currentStatus.includes('delivered') ||
            currentStatus.includes('completed') ||
            currentStatus.includes('transit') ||
            currentStatus.includes('out for delivery');

        const syncStatus = String(data.syncStatus || '').toLowerCase();
        const needsResend = syncStatus === 'failed' || syncStatus === 'pending' || !syncStatus;

        if (!isAlreadyFinalOrTransit && needsResend) {
            try {
                const resendRes = await api.post<any>(`/api/dms-integration/tasks/${taskId}/resend`, {});
                const resendData = resendRes?.data?.data ?? resendRes?.data;
                if (resendData) {
                    data = { ...data, ...resendData };
                }
            } catch {
                // Outbound DMS call may fail in offline/local or unconfigured environments; continue local sync
            }
        }

        const postResendStatus = String(data.dmsStatus || '').toLowerCase();
        const hasRealDmsStatus =
            postResendStatus === 'assigned' ||
            postResendStatus === 'pending' ||
            postResendStatus.includes('transit') ||
            postResendStatus.includes('out for delivery') ||
            postResendStatus.includes('delivered') ||
            postResendStatus.includes('completed');

        if (!hasRealDmsStatus) {
            const taskType = data.taskType;
            const packageType = data.packageType;
            const weight = data.weight;
            const itemCount = data.itemCount;

            await api.put(`/api/dms-integration/tasks/${taskId}/delivery-details`, {
                recipientName: data.recipientName || 'Operations Dispatch',
                recipientContact: data.recipientContact || '09123456789',
                deliveryAddress: data.deliveryAddress || 'Metro Manila',
                area: data.area || '',
                packageDescription: data.packageDescription || '',
                senderAddress: data.senderAddress || 'STARS Operations Office',
                specialInstructions: data.specialInstructions || '',
                courierEmployeeId: data.courierEmployeeId || '',
                courierFullName: data.courierFullName || '',
                taskType: taskType || data.taskType,
                packageType: packageType || data.packageType,
                weight: weight || data.weight,
                itemCount: itemCount ?? data.itemCount,
                dmsOrderId: data.dmsOrderId,
                dmsWaybillNo: data.dmsWaybillNo,
                dmsStatus: 'Pending for Delivery',
            });
        }
    } catch {
        // Silently ignore if task has no delivery details
    }
};
