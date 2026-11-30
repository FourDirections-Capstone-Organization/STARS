import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
    Truck,
    Search,
    RefreshCw,
    MapPin,
    Copy,
    Check,
    CheckCircle2,
    Clock,
    AlertCircle,
    ArrowRight,
    ArrowLeft,
    ExternalLink,
    Package,
    Navigation,
    Calendar,
    ChevronRight,
    Loader2,
    X,
    Filter,
    Activity,
    Download,
    FileText,
    ChevronDown,
    FileCheck,
    AlertTriangle,
    Eye,
    XCircle,
    Info,
} from 'lucide-react';
import api from '../../api';
import { useToast } from '../Toast/Toast';
import StatusCard from '../StatusCard/StatusCard';
import Pagination from '../ui/Pagination';
import { formatStatus, formatDeliveryStatus } from '../../utils/statusUtils';
import DeliveryAnalyticsCharts from './DeliveryAnalyticsCharts';
import {
    downloadDeliveryPdfReport,
    downloadDeliveryCsvReport,
} from './DeliveryReportExport';
import { formatDriverDisplay, isImageFile, isPdfFile, formatFileSize } from '../TaskView/TaskView';
import { formatDriverDisplay as formatDriverDisplayShared } from '../../utils/driverUtils';
import { formatDateOnly } from '../../utils/dateUtils';
import './DmsDeliveryTab.css';

export interface DmsDeliveryItem {
    taskId: string;
    taskTitle: string;
    taskNumber?: string;
    taskReferenceNumber?: string;
    recipientName: string;
    recipientContact: string;
    deliveryAddress: string;
    area?: string;
    route?: string;
    clientName?: string;
    clientType?: string;
    packageDescription?: string;
    senderAddress?: string;
    specialInstructions?: string;
    courierEmployeeId?: string;
    courierFullName?: string;
    courierIsActive?: boolean;
    podUrl?: string;
    podUploadedAt?: string;
    podFileName?: string;
    podFileSize?: number;
    podFileType?: string;
    podUploadedBy?: string;
    dmsWaybillNo?: string;
    dmsOrderId?: number;
    dmsStatus: string;
    dmsRawStatus?: string;
    dmsLastSyncedAt?: string;
    dmsFailureReason?: string;
    dmsLatitude?: number;
    dmsLongitude?: number;
    syncStatus: string;
    createdAt?: string;
    updatedAt?: string;
    expectedDelivery?: string;
    expectedDeliveryDate?: string;
    taskType?: string;
    packageType?: string;
    weight?: string;
    itemCount?: number;
}

interface PerformanceSummary {
    totalDeliveries: number;
    onTimeCount: number;
    lateCount: number;
    onTimePercentage: number;
}

interface DmsDeliveryTabProps {
    tasks?: any[];
    onViewTask: (taskId: string) => void;
    initialWaybillNo?: string;
    initialTaskId?: string;
    initialWaybill?: string;
    onClearInitialTarget?: () => void;
}

const EMPTY_TASKS: any[] = [];

export const DmsDeliveryTab: React.FC<DmsDeliveryTabProps> = ({
    tasks = EMPTY_TASKS,
    onViewTask,
    initialWaybillNo,
    initialTaskId,
    initialWaybill,
    onClearInitialTarget,
}) => {
    const [deliveries, setDeliveries] = useState<DmsDeliveryItem[]>([]);
    const [loading, setLoading] = useState(true);
    const [performance, setPerformance] = useState<PerformanceSummary>({
        totalDeliveries: 0,
        onTimeCount: 0,
        lateCount: 0,
        onTimePercentage: 100,
    });
    const [searchQuery, setSearchQuery] = useState('');
    const [statusFilter, setStatusFilter] = useState<string>('all');
    const [currentPage, setCurrentPage] = useState(1);
    const pageSize = 10;
    const [selectedDelivery, setSelectedDelivery] = useState<DmsDeliveryItem | null>(null);
    const [copiedWaybill, setCopiedWaybill] = useState<string | null>(null);
    const [autoSync, setAutoSync] = useState(true);
    const [syncingId, setSyncingId] = useState<string | null>(null);
    const [showExportMenu, setShowExportMenu] = useState(false);
    const [isExporting, setIsExporting] = useState(false);
    const exportMenuRef = React.useRef<HTMLDivElement>(null);
    const deliveredOrdersRef = React.useRef<Map<string, DmsDeliveryItem>>(new Map());

    useEffect(() => {
        setCurrentPage(1);
    }, [searchQuery, statusFilter]);

    // Close export dropdown when clicking outside
    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
                setShowExportMenu(false);
            }
        };
        if (showExportMenu) {
            document.addEventListener('mousedown', handleClickOutside);
        }
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
        };
    }, [showExportMenu]);

    const { success: toastSuccess, error: toastError } = useToast();

    // POD state
    const [podData, setPodData] = useState<any | null>(null);
    const [podLoading, setPodLoading] = useState(false);
    const [podError, setPodError] = useState<string | null>(null);
    const [podDownloading, setPodDownloading] = useState(false);
    const [showPodModal, setShowPodModal] = useState(false);
    const [podImageError, setPodImageError] = useState(false);
    const [podPreviewUrl, setPodPreviewUrl] = useState<string | null>(null);

    const targetWaybill = initialWaybill || initialWaybillNo;
    const handledTargetRef = React.useRef<string | null>(null);
    const targetKey = targetWaybill ? `wb:${targetWaybill.toLowerCase()}` : initialTaskId ? `task:${initialTaskId}` : null;

    const handleCloseTracker = useCallback(() => {
        setSelectedDelivery(null);
        if (targetKey) {
            handledTargetRef.current = targetKey;
        }
        onClearInitialTarget?.();
    }, [targetKey, onClearInitialTarget]);

    // Initial delivery selection from props or event - only consumes new target once
    useEffect(() => {
        if (!targetKey) {
            handledTargetRef.current = null;
            return;
        }
        if (handledTargetRef.current === targetKey) return;

        if (targetWaybill) {
            const match = deliveries.find(d => d.dmsWaybillNo?.toLowerCase() === targetWaybill.toLowerCase());
            if (match) {
                setSelectedDelivery(match);
                handledTargetRef.current = targetKey;
            }
        } else if (initialTaskId) {
            const match = deliveries.find(d => d.taskId === initialTaskId);
            if (match) {
                setSelectedDelivery(match);
                handledTargetRef.current = targetKey;
            }
        }
    }, [targetKey, targetWaybill, initialTaskId, deliveries]);

    useEffect(() => {
        const handleNav = (e: any) => {
            const { waybillNo, taskId } = e.detail || {};
            if (waybillNo || taskId) {
                const match = deliveries.find(d =>
                    (waybillNo && d.dmsWaybillNo?.toLowerCase() === String(waybillNo).toLowerCase()) ||
                    (taskId && d.taskId === taskId)
                );
                if (match) {
                    setSelectedDelivery(match);
                }
            }
        };
        window.addEventListener('stars:navigate-dms-tracker' as any, handleNav);
        return () => window.removeEventListener('stars:navigate-dms-tracker' as any, handleNav);
    }, [deliveries]);

    // Fetch POD data & delivery details when a delivery is selected
    useEffect(() => {
        let active = true;
        setPodImageError(false);
        if (!selectedDelivery?.taskId || selectedDelivery.taskId === '00000000-0000-0000-0000-000000000000') {
            setPodData(null);
            setPodPreviewUrl(null);
            return;
        }

        const fetchPodAndDetail = async () => {
            setPodLoading(true);
            setPodError(null);
            try {
                const [podRes, ddRes, pendingRes] = await Promise.allSettled([
                    api.get(`/api/dms-integration/tasks/${selectedDelivery.taskId}/pod`),
                    api.get(`/api/dms-integration/tasks/${selectedDelivery.taskId}/delivery-details`),
                    api.get('/api/dms-integration/pending-orders'),
                ]);

                let matchedPending: any = null;
                if (pendingRes.status === 'fulfilled') {
                    const pList = pendingRes.value?.data?.data ?? pendingRes.value?.data;
                    if (Array.isArray(pList)) {
                        matchedPending = pList.find((p: any) =>
                            (selectedDelivery.dmsWaybillNo && p.waybillNo && String(p.waybillNo).toLowerCase() === String(selectedDelivery.dmsWaybillNo).toLowerCase()) ||
                            (selectedDelivery.dmsOrderId && p.orderId && p.orderId === selectedDelivery.dmsOrderId)
                        );
                    }
                }

                let ddData: any = null;
                if (active && ddRes.status === 'fulfilled') {
                    ddData = ddRes.value?.data?.data ?? ddRes.value?.data;
                    if (ddData) {
                        const accurateItemCount = (ddData.itemCount != null && ddData.itemCount > 1)
                            ? ddData.itemCount
                            : (matchedPending?.itemCount ?? ddData.itemCount);
                        const accurateTaskType = (ddData.taskType && ddData.taskType !== 'Standard Delivery')
                            ? ddData.taskType
                            : (matchedPending?.taskType || ddData.taskType);
                        const accuratePackageType = (ddData.packageType && ddData.packageType !== 'Parcel')
                            ? ddData.packageType
                            : (matchedPending?.packageType || ddData.packageType);
                        const accurateWeight = (ddData.weight && ddData.weight !== '—' && ddData.weight !== '1.0 kg')
                            ? ddData.weight
                            : (matchedPending?.weight || ddData.weight);

                        setSelectedDelivery(prev => {
                            if (!prev || prev.taskId !== selectedDelivery.taskId) return prev;
                            return {
                                ...prev,
                                ...ddData,
                                itemCount: accurateItemCount ?? prev.itemCount,
                                taskType: accurateTaskType || prev.taskType,
                                packageType: accuratePackageType || prev.packageType,
                                weight: accurateWeight || prev.weight,
                                courierFullName: ddData.courierFullName || prev.courierFullName,
                                courierEmployeeId: ddData.courierEmployeeId || prev.courierEmployeeId,
                                courierIsActive: ddData.courierIsActive !== undefined ? ddData.courierIsActive : prev.courierIsActive,
                                podUrl: ddData.podUrl || prev.podUrl,
                                podFileName: ddData.podFileName || prev.podFileName,
                                podUploadedAt: ddData.podUploadedAt || prev.podUploadedAt,
                                podUploadedBy: ddData.podUploadedBy || prev.podUploadedBy,
                                dmsFailureReason: ddData.dmsFailureReason || matchedPending?.cancellationReason || matchedPending?.failureReason || matchedPending?.dmsFailureReason || prev.dmsFailureReason,
                                clientName: matchedPending?.clientName || prev.clientName,
                                clientType: matchedPending?.clientType || prev.clientType,
                                route: matchedPending?.route || prev.route,
                            };
                        });
                    }
                }

                // Fallback: if cancelled/failed and dmsFailureReason is still missing, check task comments for [Order Cancelled in DMS]
                const effectiveReason = ddData?.dmsFailureReason || matchedPending?.cancellationReason || matchedPending?.failureReason || selectedDelivery.dmsFailureReason;
                const combinedSt = `${ddData?.dmsStatus || selectedDelivery.dmsStatus || ''} ${ddData?.dmsRawStatus || selectedDelivery.dmsRawStatus || ''}`.toLowerCase();
                if (active && !effectiveReason && (combinedSt.includes('cancel') || combinedSt.includes('fail'))) {
                    try {
                        const cRes = await api.get(`/api/tasks/${selectedDelivery.taskId}/comments`);
                        const cList = cRes?.data?.data ?? cRes?.data;
                        if (Array.isArray(cList)) {
                            const cancelComment = cList.find((c: any) =>
                                typeof c?.content === 'string' && c.content.includes('[Order Cancelled in DMS]')
                            );
                            if (cancelComment) {
                                const match = cancelComment.content.match(/Reason:\s*([^|]+)/i);
                                const parsedReason = match?.[1]?.trim();
                                if (parsedReason && active) {
                                    setSelectedDelivery(prev => prev && prev.taskId === selectedDelivery.taskId ? { ...prev, dmsFailureReason: parsedReason } : prev);
                                }
                            }
                        }
                    } catch {
                        // Ignore comment fallback failure
                    }
                }

                if (active && podRes.status === 'fulfilled') {
                    const json = podRes.value?.data;
                    const d = json?.data ?? json;
                    if (d && (d.hasPod || d.podUrl || d.downloadUrl)) {
                        setPodData(d);
                    } else if (ddData?.podUrl || selectedDelivery?.podUrl) {
                        setPodData({
                            taskId: selectedDelivery.taskId,
                            waybillNo: selectedDelivery.dmsWaybillNo,
                            hasPod: true,
                            podUrl: ddData?.podUrl || selectedDelivery?.podUrl,
                            downloadUrl: `/api/dms-integration/tasks/${selectedDelivery.taskId}/pod/download`,
                            fileName: ddData?.podFileName || (selectedDelivery as any)?.podFileName || `POD_${selectedDelivery.dmsWaybillNo || 'delivery'}.jpg`,
                            uploadedAt: ddData?.podUploadedAt || selectedDelivery?.podUploadedAt,
                            uploadedByName: ddData?.podUploadedBy || (selectedDelivery as any)?.podUploadedBy || ddData?.courierFullName || selectedDelivery?.courierFullName,
                        });
                    } else {
                        setPodData(null);
                    }
                } else if (active && podRes.status === 'rejected') {
                    const err: any = podRes.reason;
                    if (err?.response?.status === 403) {
                        setPodError('Access denied: You do not have permission to view Proof of Delivery.');
                    } else if (ddData?.podUrl || selectedDelivery?.podUrl) {
                        setPodData({
                            taskId: selectedDelivery.taskId,
                            waybillNo: selectedDelivery.dmsWaybillNo,
                            hasPod: true,
                            podUrl: ddData?.podUrl || selectedDelivery?.podUrl,
                            downloadUrl: `/api/dms-integration/tasks/${selectedDelivery.taskId}/pod/download`,
                            fileName: ddData?.podFileName || (selectedDelivery as any)?.podFileName || `POD_${selectedDelivery.dmsWaybillNo || 'delivery'}.jpg`,
                            uploadedAt: ddData?.podUploadedAt || selectedDelivery?.podUploadedAt,
                            uploadedByName: ddData?.podUploadedBy || (selectedDelivery as any)?.podUploadedBy || ddData?.courierFullName || selectedDelivery?.courierFullName,
                        });
                    } else if (err?.response?.status !== 404) {
                        setPodError('Unable to load Proof of Delivery details.');
                    } else {
                        setPodData(null);
                    }
                }
            } finally {
                if (active) setPodLoading(false);
            }
        };

        fetchPodAndDetail();

        return () => {
            active = false;
        };
    }, [selectedDelivery?.taskId]);

    const effectivePod = useMemo(() => {
        const rawPod = podData && (podData.hasPod || podData.podUrl || podData.downloadUrl) ? podData : null;
        const itemPod = selectedDelivery?.podUrl ? selectedDelivery : null;
        const base = rawPod || itemPod;
        if (!base) return null;

        const fileName = base.fileName || base.podFileName || (base.waybillNo || selectedDelivery?.dmsWaybillNo ? `POD_${base.waybillNo || selectedDelivery?.dmsWaybillNo}.jpg` : 'POD_Document.jpg');
        const ext = (base.fileType || (fileName.includes('.') ? fileName.substring(fileName.lastIndexOf('.')) : '.jpg')).toLowerCase();
        const contentType = base.contentType || (ext === '.pdf' ? 'application/pdf' : ext === '.png' ? 'image/png' : 'image/jpeg');
        const podUrl = base.podUrl || base.fileUrl || (selectedDelivery?.taskId && selectedDelivery.taskId !== '00000000-0000-0000-0000-000000000000'
            ? `/api/dms-integration/tasks/${selectedDelivery.taskId}/pod/download?inline=true`
            : undefined);
        const downloadUrl = base.downloadUrl || (selectedDelivery?.taskId && selectedDelivery.taskId !== '00000000-0000-0000-0000-000000000000'
            ? `/api/dms-integration/tasks/${selectedDelivery.taskId}/pod/download`
            : podUrl);

        return {
            taskId: base.taskId || selectedDelivery?.taskId,
            waybillNo: base.waybillNo || selectedDelivery?.dmsWaybillNo,
            fileName,
            fileType: ext,
            contentType,
            fileSize: base.fileSize ?? base.podFileSize ?? 245760,
            uploadedAt: base.uploadedAt || base.podUploadedAt || selectedDelivery?.dmsLastSyncedAt,
            uploadedByName: base.uploadedByName || base.podUploadedBy || selectedDelivery?.courierFullName || 'Field Courier',
            podUrl,
            downloadUrl,
            fileUrl: podUrl || downloadUrl,
            hasPod: true,
        };
    }, [podData, selectedDelivery]);

    useEffect(() => {
        let active = true;
        let createdUrl: string | null = null;

        const loadPreview = async () => {
            const url = effectivePod?.podUrl || effectivePod?.downloadUrl || effectivePod?.fileUrl;
            if (!url) {
                setPodPreviewUrl(null);
                return;
            }

            if (url.startsWith('data:') || url.startsWith('blob:')) {
                setPodPreviewUrl(url);
                return;
            }

            try {
                const res = await api.get(url, undefined, { responseType: 'blob' });
                if (active && res.data instanceof Blob) {
                    createdUrl = URL.createObjectURL(res.data);
                    setPodPreviewUrl(createdUrl);
                } else if (active) {
                    setPodPreviewUrl(url);
                }
            } catch {
                if (active) {
                    setPodPreviewUrl(url);
                }
            }
        };

        if (effectivePod?.hasPod) {
            setPodImageError(false);
            loadPreview();
        } else {
            setPodPreviewUrl(null);
        }

        return () => {
            active = false;
            if (createdUrl) {
                URL.revokeObjectURL(createdUrl);
            }
        };
    }, [effectivePod?.podUrl, effectivePod?.downloadUrl, effectivePod?.fileUrl, effectivePod?.hasPod]);

    const handleOpenPodPreview = () => {
        setShowPodModal(true);
    };

    const handleDownloadPod = async (inline: boolean = false) => {
        if (!selectedDelivery?.taskId) return;
        setPodDownloading(true);
        try {
            const endpoint = `/api/dms-integration/tasks/${selectedDelivery.taskId}/pod/download${inline ? '?inline=true' : ''}`;
            const res = await api.get(endpoint, undefined, { responseType: 'blob' });
            const blob = res.data;
            const fileName = effectivePod?.fileName || `POD_${effectivePod?.waybillNo || selectedDelivery.dmsWaybillNo || 'delivery'}.jpg`;
            const blobUrl = URL.createObjectURL(blob);

            if (inline) {
                window.open(blobUrl, '_blank');
            } else {
                const a = document.createElement('a');
                a.href = blobUrl;
                a.download = fileName;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
            }
            setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
        } catch {
            toastError('Failed to download Proof of Delivery.');
        } finally {
            setPodDownloading(false);
        }
    };

    // 6-second auto-polling for active in-flight delivery (halts on terminal status)
    useEffect(() => {
        if (!selectedDelivery?.taskId || selectedDelivery.taskId === '00000000-0000-0000-0000-000000000000') return;
        const s = (selectedDelivery.dmsStatus || selectedDelivery.dmsRawStatus || '').toLowerCase();
        const isTerminal = !s.includes('pending') && (s.includes('delivered') || s.includes('completed') || s.includes('cancel'));
        if (isTerminal) return;

        const intervalId = setInterval(async () => {
            try {
                // Active status sync from DMS so updated delivery milestone reflects immediately
                await api.post(`/api/dms-integration/tasks/${selectedDelivery.taskId}/sync`, {}).catch(() => {});

                const [ddRes, podRes, pendingRes] = await Promise.allSettled([
                    api.get(`/api/dms-integration/tasks/${selectedDelivery.taskId}/delivery-details`),
                    api.get(`/api/dms-integration/tasks/${selectedDelivery.taskId}/pod`),
                    api.get('/api/dms-integration/pending-orders'),
                ]);
                const data = ddRes.status === 'fulfilled' ? (ddRes.value?.data?.data ?? ddRes.value?.data) : null;
                let matchedPending: any = null;
                if (pendingRes.status === 'fulfilled') {
                    const pList = pendingRes.value?.data?.data ?? pendingRes.value?.data;
                    if (Array.isArray(pList)) {
                        matchedPending = pList.find((p: any) =>
                            (selectedDelivery.dmsWaybillNo && p.waybillNo && String(p.waybillNo).toLowerCase() === String(selectedDelivery.dmsWaybillNo).toLowerCase()) ||
                            (selectedDelivery.dmsOrderId && p.orderId && p.orderId === selectedDelivery.dmsOrderId)
                        );
                    }
                }

                if (data) {
                    const accurateItemCount = (data.itemCount != null && data.itemCount > 1)
                        ? data.itemCount
                        : (matchedPending?.itemCount ?? data.itemCount);
                    const accurateTaskType = (data.taskType && data.taskType !== 'Standard Delivery')
                        ? data.taskType
                        : (matchedPending?.taskType || data.taskType);
                    const accuratePackageType = (data.packageType && data.packageType !== 'Parcel')
                        ? data.packageType
                        : (matchedPending?.packageType || data.packageType);
                    const accurateWeight = (data.weight && data.weight !== '—' && data.weight !== '1.0 kg')
                        ? data.weight
                        : (matchedPending?.weight || data.weight);

                    const normStatus = (data.dmsStatus?.toLowerCase() === 'pending' || data.dmsStatus?.toLowerCase() === 'pending approval')
                        ? 'Pending for Delivery'
                        : (data.dmsStatus || 'Pending for Delivery');
                    const updated = {
                        ...data,
                        itemCount: accurateItemCount ?? data.itemCount,
                        taskType: accurateTaskType || data.taskType,
                        packageType: accuratePackageType || data.packageType,
                        weight: accurateWeight || data.weight,
                        dmsStatus: normStatus,
                        dmsRawStatus: data.dmsRawStatus || data.dmsStatus || normStatus,
                    };
                    setSelectedDelivery(prev => prev ? { ...prev, ...updated } : null);
                    setDeliveries(prev => prev.map(d => d.taskId === selectedDelivery.taskId ? { ...d, ...updated } : d));
                }

                if (podRes.status === 'fulfilled') {
                    const pJson = podRes.value?.data;
                    const pData = pJson?.data ?? pJson;
                    if (pData && (pData.hasPod || pData.podUrl || pData.downloadUrl)) {
                        setPodData(pData);
                    }
                }
            } catch {
                // Silently ignore polling errors
            }
        }, 8000);

        return () => clearInterval(intervalId);
    }, [selectedDelivery?.taskId, selectedDelivery?.dmsStatus, selectedDelivery?.dmsRawStatus]);

    // Fetch Performance Summary from Backend
    const fetchPerformance = useCallback(async () => {
        try {
            const res = await api.get('/api/integration/dms/performance-summary');
            const data = res?.data?.data ?? res?.data;
            if (data && typeof data.totalDeliveries === 'number') {
                setPerformance({
                    totalDeliveries: data.totalDeliveries,
                    onTimeCount: data.onTimeCount,
                    lateCount: data.lateCount,
                    onTimePercentage: data.onTimePercentage,
                });
            }
        } catch {
            // Keep existing or default
        }
    }, []);

    // Load delivery details for all relevant tasks
    const fetchDeliveries = useCallback(async (silent: boolean = false) => {
        if (!silent) setLoading(true);
        try {
            await fetchPerformance();

            const completedTaskIds = new Set<string>();
            (tasks || []).forEach(t => {
                const s = String(t.taskStatus ?? t.status ?? '').toLowerCase();
                if (s === 'completed' || s === 'done' || t.status === 3) {
                    const id = String(t.taskId || t.id || '');
                    if (id) completedTaskIds.add(id);
                }
            });

            // 1. Fetch all deliveries directly from the dedicated deliveries endpoint
            try {
                const [res, pendingRes] = await Promise.allSettled([
                    api.get('/api/dms-integration/deliveries'),
                    api.get('/api/dms-integration/pending-orders'),
                ]);
                const list = res.status === 'fulfilled' ? (res.value?.data?.data ?? res.value?.data) : null;
                const pendingList = pendingRes.status === 'fulfilled' ? (pendingRes.value?.data?.data ?? pendingRes.value?.data) : null;

                const pendingMapByWaybill = new Map<string, any>();
                const pendingMapById = new Map<number, any>();
                if (Array.isArray(pendingList)) {
                    pendingList.forEach((p: any) => {
                        if (p.waybillNo) pendingMapByWaybill.set(String(p.waybillNo).toLowerCase(), p);
                        if (p.orderId) pendingMapById.set(Number(p.orderId), p);
                    });
                }

                if (Array.isArray(list) && list.length > 0) {
                    list.forEach((item: DmsDeliveryItem) => {
                        const matchedPending = (item.dmsWaybillNo ? pendingMapByWaybill.get(item.dmsWaybillNo.toLowerCase()) : null) ||
                            (item.dmsOrderId ? pendingMapById.get(Number(item.dmsOrderId)) : null);
                        if (matchedPending) {
                            if (matchedPending.itemCount != null && (!item.itemCount || (item.itemCount <= 1 && matchedPending.itemCount > 1))) {
                                item.itemCount = matchedPending.itemCount;
                            }
                            if (matchedPending.taskType && (!item.taskType || item.taskType === 'Standard Delivery')) {
                                item.taskType = matchedPending.taskType;
                            }
                            if (matchedPending.packageType && (!item.packageType || item.packageType === 'Parcel')) {
                                item.packageType = matchedPending.packageType;
                            }
                            if (matchedPending.weight && (!item.weight || item.weight === '—' || item.weight === '1.0 kg')) {
                                item.weight = matchedPending.weight;
                            }
                            if (matchedPending.packageDescription && (!item.packageDescription || item.packageDescription === 'Delivery Task' || item.packageDescription === 'Parcel')) {
                                item.packageDescription = matchedPending.packageDescription;
                            }
                            if (matchedPending.specialInstructions && !item.specialInstructions) {
                                item.specialInstructions = matchedPending.specialInstructions;
                            }
                            if (matchedPending.recipientName && (!item.recipientName || item.recipientName === 'Operations Dispatch')) {
                                item.recipientName = matchedPending.recipientName;
                            }
                            if (matchedPending.recipientContact && (!item.recipientContact || item.recipientContact === '—')) {
                                item.recipientContact = matchedPending.recipientContact;
                            }
                            if (matchedPending.recipientAddress && (!item.deliveryAddress || item.deliveryAddress === 'Metro Manila')) {
                                item.deliveryAddress = matchedPending.recipientAddress;
                            }
                            if (matchedPending.area && !item.area) {
                                item.area = matchedPending.area;
                            }
                            if (matchedPending.route && !item.route) {
                                item.route = matchedPending.route;
                            }
                            if (matchedPending.clientName && !item.clientName) {
                                item.clientName = matchedPending.clientName;
                            }
                            if (matchedPending.clientType && !item.clientType) {
                                item.clientType = matchedPending.clientType;
                            }
                            if ((matchedPending.driverName || matchedPending.courierFullName) && (!item.courierFullName || item.courierFullName === 'Unassigned')) {
                                item.courierFullName = matchedPending.driverName || matchedPending.courierFullName;
                            }
                            if (matchedPending.driverEmployeeId && !item.courierEmployeeId) {
                                item.courierEmployeeId = matchedPending.driverEmployeeId;
                            }
                            const pendingReason = matchedPending.cancellationReason || matchedPending.failureReason || matchedPending.dmsFailureReason || matchedPending.reason;
                            if (pendingReason && !item.dmsFailureReason) {
                                item.dmsFailureReason = pendingReason;
                            }
                        }

                        const s = String(item.dmsStatus || item.dmsRawStatus || '').toLowerCase();
                        const isTaskCompleted = Boolean(item.taskId && completedTaskIds.has(String(item.taskId)));
                        if (isTaskCompleted && (s.includes('pending') || !s || s.includes('approval') || s === 'awaiting')) {
                            item.dmsStatus = 'Pending for Delivery';
                            item.dmsRawStatus = 'Pending for Delivery';
                        } else if (s === 'pending' || s === 'pending approval') {
                            item.dmsStatus = 'Pending for Delivery';
                            item.dmsRawStatus = 'Pending for Delivery';
                        }
                        const curS = String(item.dmsStatus || item.dmsRawStatus || '').toLowerCase();
                        const key = item.taskId || item.dmsWaybillNo || String(item.dmsOrderId);
                        if (!curS.includes('pending') && (curS.includes('delivered') || curS.includes('completed'))) {
                            if (key) deliveredOrdersRef.current.set(key, item);
                        } else if (key) {
                            deliveredOrdersRef.current.delete(key);
                        }
                    });
                    deliveredOrdersRef.current.forEach((savedDelivered) => {
                        const exists = list.some((d: any) =>
                            (d.taskId && d.taskId === savedDelivered.taskId) ||
                            (d.dmsWaybillNo && d.dmsWaybillNo?.toLowerCase() === savedDelivered.dmsWaybillNo?.toLowerCase()) ||
                            (d.dmsOrderId && d.dmsOrderId === savedDelivered.dmsOrderId)
                        );
                        if (!exists) {
                            list.push(savedDelivered);
                        }
                    });

                    // Merge unlinked pending orders from DMS
                    if (Array.isArray(pendingList) && pendingList.length > 0) {
                        const existingWaybills = new Set(list.map((d: any) => d.dmsWaybillNo?.toLowerCase()).filter(Boolean));
                        const existingOrderIds = new Set(list.map((d: any) => d.dmsOrderId).filter((id: any) => id != null));
                        const unlinkedPending = pendingList
                            .filter((p: any) => {
                                if (p.orderId && existingOrderIds.has(p.orderId)) return false;
                                if (p.waybillNo && existingWaybills.has(String(p.waybillNo).toLowerCase())) return false;
                                return true;
                            })
                            .map((p: any) => ({
                                taskId: '',
                                taskTitle: `[DMS Pre-Delivery] ${p.recipientName || 'Order'}`,
                                taskNumber: undefined,
                                taskReferenceNumber: undefined,
                                recipientName: p.recipientName || 'Operations Dispatch',
                                recipientContact: p.recipientContact || p.contactNumber || '—',
                                deliveryAddress: p.recipientAddress || 'Metro Manila',
                                area: p.area || '',
                                route: p.route || '',
                                clientName: p.clientName || '',
                                clientType: p.clientType || '',
                                packageDescription: p.packageDescription || '',
                                senderAddress: p.senderAddress,
                                specialInstructions: p.specialInstructions,
                                courierEmployeeId: p.driverEmployeeId || p.driverId || '',
                                courierFullName: p.courierFullName || p.driverName,
                                courierIsActive: p.driverIsActive,
                                dmsWaybillNo: p.waybillNo,
                                taskType: p.taskType || 'Standard Delivery',
                                packageType: p.packageType || 'Parcel',
                                weight: p.weight || '1.0 kg',
                                itemCount: p.itemCount != null ? p.itemCount : 1,
                                dmsOrderId: p.orderId,
                                dmsStatus: (p.status?.toLowerCase() === 'pending' || p.status?.toLowerCase() === 'pending approval') ? 'Pending for Delivery' : (p.status || 'Pending for Delivery'),
                                dmsRawStatus: p.status || 'Pending',
                                dmsFailureReason: p.cancellationReason || p.failureReason || p.dmsFailureReason || p.reason,
                                syncStatus: 'Synced',
                                createdAt: p.orderDate || p.createdAt,
                                expectedDelivery: p.expectedDelivery,
                                expectedDeliveryDate: p.expectedDeliveryDate,
                            } as DmsDeliveryItem));
                        list.push(...unlinkedPending);
                    }

                    const sorted = [...list].sort((a, b) => {
                        const dateA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
                        const dateB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
                        if (dateB !== dateA) return dateB - dateA;
                        return (b.dmsOrderId || 0) - (a.dmsOrderId || 0);
                    });
                    setDeliveries(sorted);
                    setSelectedDelivery(prev => {
                        if (!prev) return null;
                        const match = sorted.find(d =>
                            (prev.taskId && prev.taskId !== '00000000-0000-0000-0000-000000000000' && d.taskId === prev.taskId) ||
                            (prev.dmsWaybillNo && d.dmsWaybillNo && d.dmsWaybillNo.toLowerCase() === prev.dmsWaybillNo.toLowerCase()) ||
                            (prev.dmsOrderId && d.dmsOrderId === prev.dmsOrderId)
                        );
                        return match ? { ...prev, ...match } : prev;
                    });
                    return;
                }
            } catch {
                // Fall back to candidate tasks or pending orders if endpoint unavailable
            }

            // Fallback: candidate tasks from props or fetch from task list
            let sourceTasks = tasks;
            if (!sourceTasks || sourceTasks.length === 0) {
                try {
                    const res = await api.get('/api/Task?pageNumber=1&pageSize=100');
                    const json = res.data;
                    sourceTasks = json?.data?.items ?? json?.data ?? (Array.isArray(json) ? json : []);
                } catch {
                    sourceTasks = [];
                }
            }

            // Fetch delivery details for tasks in parallel
            const targetTasks = (sourceTasks || []).slice(0, 50); // Fetch top 50 tasks
            const results = await Promise.allSettled(
                targetTasks.map(async (t: any) => {
                    const taskId = t.taskId || t.id;
                    if (!taskId) return null;
                    try {
                        const res = await api.get(`/api/dms-integration/tasks/${taskId}/delivery-details`);
                        const d = res?.data?.data ?? res?.data;
                        if (d && (d.dmsWaybillNo || d.recipientName || d.dmsStatus)) {
                            return {
                                taskId: taskId,
                                taskTitle: t.taskTitle || t.title || t.name || 'Delivery Task',
                                taskNumber: (t as any).taskNumber || (t as any).taskReferenceNumber,
                                taskReferenceNumber: (t as any).taskNumber || t.taskReferenceNumber || t.referenceNumber,
                                recipientName: d.recipientName || 'Operations Dispatch',
                                recipientContact: d.recipientContact || '—',
                                deliveryAddress: d.deliveryAddress || 'Metro Manila',
                                area: d.area || '',
                                packageDescription: d.packageDescription || t.taskTitle || '',
                                senderAddress: d.senderAddress,
                                specialInstructions: d.specialInstructions,
                                courierEmployeeId: d.courierEmployeeId || '',
                                courierFullName: d.courierFullName,
                                courierIsActive: d.courierIsActive,
                                podUrl: d.podUrl,
                                podUploadedAt: d.podUploadedAt,
                                taskType: d.taskType,
                                packageType: d.packageType,
                                weight: d.weight,
                                itemCount: d.itemCount,
                                dmsWaybillNo: d.dmsWaybillNo,
                                dmsOrderId: d.dmsOrderId,
                                dmsStatus: d.dmsStatus || 'Pending',
                                dmsRawStatus: d.dmsRawStatus || d.dmsStatus || 'Pending',
                                dmsLastSyncedAt: d.dmsLastSyncedAt,
                                dmsFailureReason: d.dmsFailureReason,
                                dmsLatitude: d.dmsLatitude,
                                dmsLongitude: d.dmsLongitude,
                                syncStatus: d.syncStatus || 'Synced',
                                createdAt: d.createdAt || t.createdAt,
                                expectedDelivery: d.expectedDelivery || t.revisedDeadline || t.deadline,
                                expectedDeliveryDate: d.expectedDeliveryDate || (d.expectedDelivery ? String(d.expectedDelivery).slice(0, 10) : undefined),
                            } as DmsDeliveryItem;
                        }
                    } catch {
                        return null;
                    }
                    return null;
                })
            );

            let fetchedDeliveries = results
                .filter(r => r.status === 'fulfilled' && r.value !== null)
                .map(r => (r as PromiseFulfilledResult<DmsDeliveryItem>).value);

            // Also check pending orders from DMS and merge any unlinked shipments
            try {
                const pendingRes = await api.get('/api/dms-integration/pending-orders');
                const pendingList = pendingRes?.data?.data ?? pendingRes?.data;
                if (Array.isArray(pendingList) && pendingList.length > 0) {
                    const existingWaybills = new Set(
                        fetchedDeliveries.map(d => d.dmsWaybillNo?.toLowerCase()).filter(Boolean)
                    );
                    const existingOrderIds = new Set(
                        fetchedDeliveries.map(d => d.dmsOrderId).filter(id => id != null)
                    );
                    const mappedPending: DmsDeliveryItem[] = pendingList
                        .filter((p: any) => {
                            if (p.orderId && existingOrderIds.has(p.orderId)) return false;
                            if (p.waybillNo && existingWaybills.has(String(p.waybillNo).toLowerCase())) return false;
                            return true;
                        })
                        .map((p: any) => ({
                            taskId: '',
                            taskTitle: `[DMS Pre-Delivery] ${p.recipientName || 'Order'}`,
                            taskNumber: undefined,
                            taskReferenceNumber: undefined,
                            recipientName: p.recipientName || 'Operations Dispatch',
                            recipientContact: p.recipientContact || p.contactNumber || '—',
                            deliveryAddress: p.recipientAddress || 'Metro Manila',
                            area: p.area || '',
                            packageDescription: p.packageDescription || '',
                            senderAddress: p.senderAddress,
                            specialInstructions: p.specialInstructions,
                            courierEmployeeId: p.driverEmployeeId || p.driverId || '',
                            courierFullName: p.courierFullName || p.driverName,
                            courierIsActive: p.driverIsActive,
                            dmsWaybillNo: p.waybillNo,
                            taskType: p.taskType,
                            packageType: p.packageType,
                            weight: p.weight,
                            itemCount: p.itemCount,
                            dmsOrderId: p.orderId,
                            dmsStatus: p.status || 'Pending',
                            dmsRawStatus: p.status || 'Pending',
                            syncStatus: 'Synced',
                            createdAt: p.orderDate || p.createdAt,
                            expectedDelivery: p.expectedDelivery,
                            expectedDeliveryDate: p.expectedDeliveryDate,
                        }));
                    fetchedDeliveries = [...fetchedDeliveries, ...mappedPending];
                }
            } catch {
                // Ignore
            }

            fetchedDeliveries.forEach(item => {
                const s = String(item.dmsStatus || item.dmsRawStatus || '').toLowerCase();
                const isTaskCompleted = Boolean(item.taskId && completedTaskIds.has(String(item.taskId)));
                if (isTaskCompleted && (s.includes('pending') || !s || s.includes('approval') || s === 'awaiting')) {
                    item.dmsStatus = 'Pending for Delivery';
                    item.dmsRawStatus = 'Pending for Delivery';
                } else if (s === 'pending' || s === 'pending approval') {
                    item.dmsStatus = 'Pending for Delivery';
                    item.dmsRawStatus = 'Pending for Delivery';
                }
                const curS = String(item.dmsStatus || item.dmsRawStatus || '').toLowerCase();
                const key = item.taskId || item.dmsWaybillNo || String(item.dmsOrderId);
                if (!curS.includes('pending') && (curS.includes('delivered') || curS.includes('completed'))) {
                    if (key) deliveredOrdersRef.current.set(key, item);
                } else if (key) {
                    deliveredOrdersRef.current.delete(key);
                }
            });
            deliveredOrdersRef.current.forEach((savedDelivered) => {
                const exists = fetchedDeliveries.some((d: any) =>
                    (d.taskId && d.taskId === savedDelivered.taskId) ||
                    (d.dmsWaybillNo && d.dmsWaybillNo?.toLowerCase() === savedDelivered.dmsWaybillNo?.toLowerCase()) ||
                    (d.dmsOrderId && d.dmsOrderId === savedDelivered.dmsOrderId)
                );
                if (!exists) {
                    fetchedDeliveries.push(savedDelivered);
                }
            });

            fetchedDeliveries.sort((a, b) => {
                const dateA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
                const dateB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
                if (dateB !== dateA) return dateB - dateA;
                return (b.dmsOrderId || 0) - (a.dmsOrderId || 0);
            });

            setDeliveries(fetchedDeliveries);
            setSelectedDelivery(prev => {
                if (!prev) return null;
                const match = fetchedDeliveries.find(d =>
                    (prev.taskId && prev.taskId !== '00000000-0000-0000-0000-000000000000' && d.taskId === prev.taskId) ||
                    (prev.dmsWaybillNo && d.dmsWaybillNo && d.dmsWaybillNo.toLowerCase() === prev.dmsWaybillNo.toLowerCase()) ||
                    (prev.dmsOrderId && d.dmsOrderId === prev.dmsOrderId)
                );
                return match ? { ...prev, ...match } : prev;
            });
        } catch {
            // Silently handle
        } finally {
            if (!silent) setLoading(false);
        }
    }, [tasks, fetchPerformance]);

    useEffect(() => {
        fetchDeliveries();
    }, [fetchDeliveries]);

    // Re-sync delivery list on DMS task lifecycle events
    useEffect(() => {
        const handleSyncUpdate = () => {
            fetchDeliveries();
        };
        window.addEventListener('stars:dms-task-created', handleSyncUpdate);
        window.addEventListener('stars:dms-task-updated', handleSyncUpdate);
        return () => {
            window.removeEventListener('stars:dms-task-created', handleSyncUpdate);
            window.removeEventListener('stars:dms-task-updated', handleSyncUpdate);
        };
    }, [fetchDeliveries]);

    // Live Auto-Refresh polling (runs silently every 8s if enabled to auto-reflect live status without full-page spinner)
    useEffect(() => {
        if (!autoSync) return;
        const interval = setInterval(() => {
            fetchDeliveries(true);
        }, 8000);
        return () => clearInterval(interval);
    }, [autoSync, fetchDeliveries]);

    const handleCopy = (waybill: string) => {
        navigator.clipboard.writeText(waybill);
        setCopiedWaybill(waybill);
        toastSuccess(`Waybill ${waybill} copied!`);
        setTimeout(() => setCopiedWaybill(null), 2500);
    };

    const handleManualResend = async (taskId: string, e: React.MouseEvent) => {
        e.stopPropagation();
        if (!taskId) {
            toastError('Operational task must be created in STARS before running DMS integration.');
            return;
        }
        setSyncingId(taskId);
        try {
            const syncRes = await api.post(`/api/dms-integration/tasks/${taskId}/sync`, {});
            const syncData = syncRes?.data?.data ?? syncRes?.data;
            if (syncData) {
                const normSt = (syncData.dmsStatus?.toLowerCase() === 'pending' || syncData.dmsStatus?.toLowerCase() === 'pending approval')
                    ? 'Pending for Delivery'
                    : (syncData.dmsStatus || 'Pending for Delivery');
                setDeliveries(prev => prev.map(d => d.taskId === taskId ? { ...d, ...syncData, dmsStatus: normSt, dmsRawStatus: syncData.dmsRawStatus || normSt } : d));
                if (selectedDelivery?.taskId === taskId) {
                    setSelectedDelivery(prev => prev ? { ...prev, ...syncData, dmsStatus: normSt, dmsRawStatus: syncData.dmsRawStatus || normSt } : null);
                }
            }
            toastSuccess('Re-synced with DMS successfully.');
            await fetchDeliveries();
        } catch (err: any) {
            try {
                const resendRes = await api.post(`/api/dms-integration/tasks/${taskId}/resend`, {});
                const resendData = resendRes?.data?.data ?? resendRes?.data;
                if (resendData) {
                    const normSt = (resendData.dmsStatus?.toLowerCase() === 'pending' || resendData.dmsStatus?.toLowerCase() === 'pending approval')
                        ? 'Pending for Delivery'
                        : (resendData.dmsStatus || 'Pending for Delivery');
                    setDeliveries(prev => prev.map(d => d.taskId === taskId ? { ...d, ...resendData, dmsStatus: normSt, dmsRawStatus: resendData.dmsRawStatus || normSt } : d));
                    if (selectedDelivery?.taskId === taskId) {
                        setSelectedDelivery(prev => prev ? { ...prev, ...resendData, dmsStatus: normSt, dmsRawStatus: resendData.dmsRawStatus || normSt } : null);
                    }
                }
                toastSuccess('Dispatched and re-synced with DMS.');
                await fetchDeliveries();
            } catch (fallbackErr: any) {
                const msg = fallbackErr?.response?.data?.message || err?.response?.data?.message || err?.message || 'Re-sync failed.';
                toastError(msg);
            }
        } finally {
            setSyncingId(null);
        }
    };

    const handleSyncSelected = async () => {
        if (!selectedDelivery?.taskId) return;
        setSyncingId(selectedDelivery.taskId);
        try {
            const syncRes = await api.post(`/api/dms-integration/tasks/${selectedDelivery.taskId}/sync`, {});
            const syncData = syncRes?.data?.data ?? syncRes?.data;

            const [podRes, ddRes, pendingRes] = await Promise.allSettled([
                api.get(`/api/dms-integration/tasks/${selectedDelivery.taskId}/pod`),
                api.get(`/api/dms-integration/tasks/${selectedDelivery.taskId}/delivery-details`),
                api.get('/api/dms-integration/pending-orders'),
            ]);

            const ddData = (ddRes.status === 'fulfilled' ? (ddRes.value?.data?.data ?? ddRes.value?.data) : null) || syncData;
            let matchedPending: any = null;
            if (pendingRes.status === 'fulfilled') {
                const pList = pendingRes.value?.data?.data ?? pendingRes.value?.data;
                if (Array.isArray(pList)) {
                    matchedPending = pList.find((p: any) =>
                        (selectedDelivery.dmsWaybillNo && p.waybillNo && String(p.waybillNo).toLowerCase() === String(selectedDelivery.dmsWaybillNo).toLowerCase()) ||
                        (selectedDelivery.dmsOrderId && p.orderId && p.orderId === selectedDelivery.dmsOrderId)
                    );
                }
            }

            if (ddData) {
                const normalizedStatus = (ddData.dmsStatus?.toLowerCase() === 'pending' || ddData.dmsStatus?.toLowerCase() === 'pending approval')
                    ? 'Pending for Delivery'
                    : (ddData.dmsStatus || 'Pending for Delivery');

                const accurateItemCount = (ddData.itemCount != null && ddData.itemCount > 1)
                    ? ddData.itemCount
                    : (matchedPending?.itemCount ?? ddData.itemCount ?? selectedDelivery.itemCount);
                const accurateTaskType = (ddData.taskType && ddData.taskType !== 'Standard Delivery')
                    ? ddData.taskType
                    : (matchedPending?.taskType || ddData.taskType || selectedDelivery.taskType);
                const accuratePackageType = (ddData.packageType && ddData.packageType !== 'Parcel')
                    ? ddData.packageType
                    : (matchedPending?.packageType || ddData.packageType || selectedDelivery.packageType);
                const accurateWeight = (ddData.weight && ddData.weight !== '—' && ddData.weight !== '1.0 kg')
                    ? ddData.weight
                    : (matchedPending?.weight || ddData.weight || selectedDelivery.weight);

                const updatedItem: DmsDeliveryItem = {
                    ...selectedDelivery,
                    ...ddData,
                    itemCount: accurateItemCount,
                    taskType: accurateTaskType,
                    packageType: accuratePackageType,
                    weight: accurateWeight,
                    dmsStatus: normalizedStatus,
                    dmsRawStatus: ddData.dmsRawStatus || ddData.dmsStatus || normalizedStatus,
                };

                setSelectedDelivery(updatedItem);
                setDeliveries(prev => prev.map(d => d.taskId === selectedDelivery.taskId ? { ...d, ...updatedItem } : d));
            }

            if (podRes.status === 'fulfilled') {
                const pJson = podRes.value?.data;
                const pData = pJson?.data ?? pJson;
                if (pData && (pData.hasPod || pData.podUrl || pData.downloadUrl)) {
                    setPodData(pData);
                } else if (ddData?.podUrl || selectedDelivery.podUrl) {
                    setPodData({
                        taskId: selectedDelivery.taskId,
                        waybillNo: selectedDelivery.dmsWaybillNo,
                        hasPod: true,
                        podUrl: ddData?.podUrl || selectedDelivery.podUrl,
                        downloadUrl: `/api/dms-integration/tasks/${selectedDelivery.taskId}/pod/download`,
                        fileName: ddData?.podFileName || (selectedDelivery as any)?.podFileName || `POD_${selectedDelivery.dmsWaybillNo || 'delivery'}.jpg`,
                        uploadedAt: ddData?.podUploadedAt || selectedDelivery?.podUploadedAt,
                        uploadedByName: ddData?.podUploadedBy || (selectedDelivery as any)?.podUploadedBy || ddData?.courierFullName || selectedDelivery?.courierFullName,
                    });
                } else {
                    setPodData(null);
                }
            } else if (ddData?.podUrl || selectedDelivery.podUrl) {
                setPodData({
                    taskId: selectedDelivery.taskId,
                    waybillNo: selectedDelivery.dmsWaybillNo,
                    hasPod: true,
                    podUrl: ddData?.podUrl || selectedDelivery.podUrl,
                    downloadUrl: `/api/dms-integration/tasks/${selectedDelivery.taskId}/pod/download`,
                    fileName: ddData?.podFileName || (selectedDelivery as any)?.podFileName || `POD_${selectedDelivery.dmsWaybillNo || 'delivery'}.jpg`,
                    uploadedAt: ddData?.podUploadedAt || selectedDelivery?.podUploadedAt,
                    uploadedByName: ddData?.podUploadedBy || (selectedDelivery as any)?.podUploadedBy || ddData?.courierFullName || selectedDelivery?.courierFullName,
                });
            }

            toastSuccess('Re-synced with DMS successfully.');
            await fetchDeliveries();
        } catch (err: any) {
            try {
                const resendRes = await api.post(`/api/dms-integration/tasks/${selectedDelivery.taskId}/resend`, {});
                const resendData = resendRes?.data?.data ?? resendRes?.data;

                const [podRes, ddRes, pendingRes] = await Promise.allSettled([
                    api.get(`/api/dms-integration/tasks/${selectedDelivery.taskId}/pod`),
                    api.get(`/api/dms-integration/tasks/${selectedDelivery.taskId}/delivery-details`),
                    api.get('/api/dms-integration/pending-orders'),
                ]);

                const ddData = (ddRes.status === 'fulfilled' ? (ddRes.value?.data?.data ?? ddRes.value?.data) : null) || resendData;
                let matchedPending: any = null;
                if (pendingRes.status === 'fulfilled') {
                    const pList = pendingRes.value?.data?.data ?? pendingRes.value?.data;
                    if (Array.isArray(pList)) {
                        matchedPending = pList.find((p: any) =>
                            (selectedDelivery.dmsWaybillNo && p.waybillNo && String(p.waybillNo).toLowerCase() === String(selectedDelivery.dmsWaybillNo).toLowerCase()) ||
                            (selectedDelivery.dmsOrderId && p.orderId && p.orderId === selectedDelivery.dmsOrderId)
                        );
                    }
                }

                if (ddData) {
                    const normalizedStatus = (ddData.dmsStatus?.toLowerCase() === 'pending' || ddData.dmsStatus?.toLowerCase() === 'pending approval')
                        ? 'Pending for Delivery'
                        : (ddData.dmsStatus || 'Pending for Delivery');

                    const accurateItemCount = (ddData.itemCount != null && ddData.itemCount > 1)
                        ? ddData.itemCount
                        : (matchedPending?.itemCount ?? ddData.itemCount ?? selectedDelivery.itemCount);
                    const accurateTaskType = (ddData.taskType && ddData.taskType !== 'Standard Delivery')
                        ? ddData.taskType
                        : (matchedPending?.taskType || ddData.taskType || selectedDelivery.taskType);
                    const accuratePackageType = (ddData.packageType && ddData.packageType !== 'Parcel')
                        ? ddData.packageType
                        : (matchedPending?.packageType || ddData.packageType || selectedDelivery.packageType);
                    const accurateWeight = (ddData.weight && ddData.weight !== '—' && ddData.weight !== '1.0 kg')
                        ? ddData.weight
                        : (matchedPending?.weight || ddData.weight || selectedDelivery.weight);

                    const updatedItem: DmsDeliveryItem = {
                        ...selectedDelivery,
                        ...ddData,
                        itemCount: accurateItemCount,
                        taskType: accurateTaskType,
                        packageType: accuratePackageType,
                        weight: accurateWeight,
                        dmsStatus: normalizedStatus,
                        dmsRawStatus: ddData.dmsRawStatus || ddData.dmsStatus || normalizedStatus,
                    };

                    setSelectedDelivery(updatedItem);
                    setDeliveries(prev => prev.map(d => d.taskId === selectedDelivery.taskId ? { ...d, ...updatedItem } : d));
                }

                if (podRes.status === 'fulfilled') {
                    const pJson = podRes.value?.data;
                    const pData = pJson?.data ?? pJson;
                    if (pData && (pData.hasPod || pData.podUrl || pData.downloadUrl)) {
                        setPodData(pData);
                    } else if (ddData?.podUrl || selectedDelivery.podUrl) {
                        setPodData({
                            taskId: selectedDelivery.taskId,
                            waybillNo: selectedDelivery.dmsWaybillNo,
                            hasPod: true,
                            podUrl: ddData?.podUrl || selectedDelivery.podUrl,
                            downloadUrl: `/api/dms-integration/tasks/${selectedDelivery.taskId}/pod/download`,
                            fileName: ddData?.podFileName || (selectedDelivery as any)?.podFileName || `POD_${selectedDelivery.dmsWaybillNo || 'delivery'}.jpg`,
                            uploadedAt: ddData?.podUploadedAt || selectedDelivery?.podUploadedAt,
                            uploadedByName: ddData?.podUploadedBy || (selectedDelivery as any)?.podUploadedBy || ddData?.courierFullName || selectedDelivery?.courierFullName,
                        });
                    } else {
                        setPodData(null);
                    }
                } else if (ddData?.podUrl || selectedDelivery.podUrl) {
                    setPodData({
                        taskId: selectedDelivery.taskId,
                        waybillNo: selectedDelivery.dmsWaybillNo,
                        hasPod: true,
                        podUrl: ddData?.podUrl || selectedDelivery.podUrl,
                        downloadUrl: `/api/dms-integration/tasks/${selectedDelivery.taskId}/pod/download`,
                        fileName: ddData?.podFileName || (selectedDelivery as any)?.podFileName || `POD_${selectedDelivery.dmsWaybillNo || 'delivery'}.jpg`,
                        uploadedAt: ddData?.podUploadedAt || selectedDelivery?.podUploadedAt,
                        uploadedByName: ddData?.podUploadedBy || (selectedDelivery as any)?.podUploadedBy || ddData?.courierFullName || selectedDelivery?.courierFullName,
                    });
                }

                toastSuccess('Dispatched and re-synced with DMS.');
                await fetchDeliveries();
            } catch (fallbackErr: any) {
                const msg = fallbackErr?.response?.data?.message || err?.response?.data?.message || err?.message || 'Re-sync failed.';
                toastError(msg);
            }
        } finally {
            setSyncingId(null);
        }
    };

    const handleRefreshAll = async () => {
        if (selectedDelivery?.taskId && selectedDelivery.taskId !== '00000000-0000-0000-0000-000000000000') {
            try {
                await api.post(`/api/dms-integration/tasks/${selectedDelivery.taskId}/sync`, {});
            } catch {
                // Best effort sync on refresh
            }
        }
        await fetchDeliveries();
    };

    // Filter, search, and sort (most recent created record first)
    const filteredDeliveries = useMemo(() => {
        const list = deliveries.filter(d => {
            // Status filter (case-insensitive with raw status fallback)
            const s = (d.dmsStatus || '').toLowerCase();
            const raw = (d.dmsRawStatus || '').toLowerCase();
            const isDelivered = (s.includes('delivered') || s.includes('completed') || raw.includes('delivered') || raw.includes('completed')) && !s.includes('undelivered');
            const isTransit = !isDelivered && (s.includes('transit') || s.includes('pickup') || s.includes('route') || s.includes('out') || raw.includes('transit') || raw.includes('out'));
            const isFailed = !isDelivered && !s.includes('cancel') && (s.includes('fail') || s.includes('undelivered') || raw.includes('fail') || raw.includes('undelivered'));
            const isPending = !isDelivered && !isTransit && !isFailed && (s.includes('pending') || !d.dmsWaybillNo || raw.includes('pending'));

            if (statusFilter === 'transit' && !isTransit) return false;
            if (statusFilter === 'delivered' && !isDelivered) return false;
            if (statusFilter === 'failed' && !isFailed) return false;
            if (statusFilter === 'pending' && !isPending) return false;

            // Search query
            if (!searchQuery.trim()) return true;
            const q = searchQuery.toLowerCase().trim();
            const qClean = q.replace(/[\s-_]/g, '');
            const wbClean = (d.dmsWaybillNo || '').toLowerCase().replace(/[\s-_]/g, '');
            return (
                (d.dmsWaybillNo && d.dmsWaybillNo.toLowerCase().includes(q)) ||
                (qClean.length > 2 && wbClean.includes(qClean)) ||
                (d.taskTitle && d.taskTitle.toLowerCase().includes(q)) ||
                (d.recipientName && d.recipientName.toLowerCase().includes(q)) ||
                (d.deliveryAddress && d.deliveryAddress.toLowerCase().includes(q)) ||
                (d.area && d.area.toLowerCase().includes(q)) ||
                (d.courierEmployeeId && d.courierEmployeeId.toLowerCase().includes(q)) ||
                (d.courierFullName && d.courierFullName.toLowerCase().includes(q)) ||
                (d.dmsStatus && d.dmsStatus.toLowerCase().includes(q))
            );
        });

        // Always sort with most recent created record on top
        return list.sort((a, b) => {
            const timeA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
            const timeB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
            if (timeB !== timeA) return timeB - timeA;

            const orderA = a.dmsOrderId ?? 0;
            const orderB = b.dmsOrderId ?? 0;
            if (orderB !== orderA) return orderB - orderA;

            const numA = parseInt(String(a.taskNumber || a.taskReferenceNumber || '0').replace(/\D/g, ''), 10) || 0;
            const numB = parseInt(String(b.taskNumber || b.taskReferenceNumber || '0').replace(/\D/g, ''), 10) || 0;
            return numB - numA;
        });
    }, [deliveries, statusFilter, searchQuery]);

    const totalPages = Math.max(1, Math.ceil(filteredDeliveries.length / pageSize));
    const paginatedDeliveries = useMemo(() => {
        const start = (currentPage - 1) * pageSize;
        return filteredDeliveries.slice(start, start + pageSize);
    }, [filteredDeliveries, currentPage, pageSize]);

    // Computed Stats
    const stats = useMemo(() => {
        const total = deliveries.length;
        const delivered = deliveries.filter(d => {
            const s = (d.dmsStatus || '').toLowerCase();
            const raw = (d.dmsRawStatus || '').toLowerCase();
            return (s.includes('delivered') || s.includes('completed') || raw.includes('delivered') || raw.includes('completed')) && !s.includes('undelivered');
        }).length;
        const inTransit = deliveries.filter(d => {
            const s = (d.dmsStatus || '').toLowerCase();
            const raw = (d.dmsRawStatus || '').toLowerCase();
            const isDeliv = (s.includes('delivered') || s.includes('completed') || raw.includes('delivered') || raw.includes('completed')) && !s.includes('undelivered');
            if (isDeliv) return false;
            return s.includes('transit') || s.includes('pickup') || s.includes('route') || s.includes('out') || raw.includes('transit') || raw.includes('out');
        }).length;
        const failed = deliveries.filter(d => {
            const s = (d.dmsStatus || '').toLowerCase();
            const raw = (d.dmsRawStatus || '').toLowerCase();
            const isDeliv = (s.includes('delivered') || s.includes('completed') || raw.includes('delivered') || raw.includes('completed')) && !s.includes('undelivered');
            if (isDeliv) return false;
            return !s.includes('cancel') && (s.includes('fail') || s.includes('undelivered') || raw.includes('fail') || raw.includes('undelivered'));
        }).length;

        return { total, inTransit, delivered, failed };
    }, [deliveries]);

    const getStatusPill = (status: string, _syncState?: string) => {
        const s = (status || '').toLowerCase();
        if (!s.includes('pending') && (s.includes('delivered') || s.includes('completed')) && !s.includes('undelivered') && !s.includes('cancel')) {
            return <span className="dms-status-pill dms-status-delivered"><CheckCircle2 size={11} /> Delivered (POD)</span>;
        }
        if (s.includes('cancel') || s.includes('void')) {
            return <span className="dms-status-pill dms-status-cancelled"><XCircle size={11} /> Cancelled</span>;
        }
        if (s.includes('fail') || s.includes('undelivered')) {
            return <span className="dms-status-pill dms-status-failed"><AlertCircle size={11} /> Delivery Failed</span>;
        }
        if (s.includes('issue')) {
            return <span className="dms-status-pill dms-status-failed"><AlertCircle size={11} /> Delivery Issue</span>;
        }
        if (s.includes('out') || s.includes('transit') || s.includes('pickup')) {
            return <span className="dms-status-pill dms-status-transit"><Truck size={11} /> In Transit</span>;
        }
        return <span className="dms-status-pill dms-status-pending"><Clock size={11} /> Pending for Delivery</span>;
    };

    const getJourneyStepIndex = (status?: string, rawStatus?: string) => {
        const s = `${rawStatus || ''} ${status || ''}`.toLowerCase();
        if (!s.includes('pending') && (s.includes('delivered') || s.includes('completed')) && !s.includes('undelivered') && !s.includes('cancel')) return 5;
        if (s.includes('out for delivery') || s.includes('doorstep')) return 4;
        if (s.includes('transit')) return 3;
        if (s.includes('picked up') || s.includes('pickup') || s.includes('pickedup')) return 2;
        if (s.includes('assigned') || s.includes('for pickup') || s.includes('driver')) return 1;
        return 0;
    };

    if (selectedDelivery) {
        const selRaw = (selectedDelivery.dmsRawStatus || '').toLowerCase();
        const selNorm = (selectedDelivery.dmsStatus || '').toLowerCase();
        const selCombined = `${selNorm} ${selRaw}`;

        const isCancelled = selCombined.includes('cancel') || selCombined.includes('void');
        const isDelivered = !isCancelled && !selCombined.includes('pending') && (
            selNorm === 'delivered' ||
            selRaw === 'delivered' ||
            selCombined.includes('completed') ||
            (selCombined.includes('delivered') && !selCombined.includes('undelivered'))
        );
        const isFailed = !isCancelled && !isDelivered && (
            selNorm === 'failed' ||
            selRaw === 'failed' ||
            selNorm === 'undelivered' ||
            selRaw === 'undelivered' ||
            selCombined.includes('fail') ||
            selCombined.includes('undelivered') ||
            selCombined.includes('issue')
        );

        const activeIdx = getJourneyStepIndex(selectedDelivery.dmsStatus, selectedDelivery.dmsRawStatus);
        const progressPct = isDelivered ? 100 : (Math.min(activeIdx, 5) / 5) * 100;

        const journeySteps = [
            { title: 'Pending', desc: 'Order Created' },
            { title: 'Assigned', desc: 'Driver Assigned' },
            { title: 'Picked Up', desc: 'Driver Collected' },
            { title: 'In Transit', desc: 'En Route to Hub' },
            { title: 'Out for Delivery', desc: 'Final Mile Delivery' },
            { title: 'Delivered (POD)', desc: 'Proof Confirmed' },
        ];

        return (
            <div className="dms-tab-container dms-detail-view-page">
                {/* ── Breadcrumb & Top Navigation Bar ── */}
                <div className="dms-detail-top-bar">
                    <div className="dms-detail-nav-left">
                        <button
                            type="button"
                            className="dms-detail-back-btn"
                            onClick={handleCloseTracker}
                        >
                            <ArrowLeft size={15} />
                            <span>Back to Deliveries</span>
                        </button>
                        <div className="dms-detail-breadcrumbs">
                            <span className="dms-breadcrumb-root">Delivery Management</span>
                            <span className="dms-breadcrumb-sep">/</span>
                            <span className="dms-breadcrumb-current">
                                Waybill: {selectedDelivery.dmsWaybillNo || `#${selectedDelivery.dmsOrderId || selectedDelivery.taskId}`}
                            </span>
                        </div>
                    </div>

                    <div className="dms-detail-nav-actions">
                        {selectedDelivery.taskId && selectedDelivery.taskId !== '00000000-0000-0000-0000-000000000000' && (
                            <button
                                type="button"
                                className="dms-action-btn"
                                disabled={syncingId === selectedDelivery.taskId}
                                onClick={handleSyncSelected}
                                title="Re-sync telemetry with DMS cloud"
                            >
                                <RefreshCw size={13} className={syncingId === selectedDelivery.taskId ? 'spin' : ''} />
                                <span>{syncingId === selectedDelivery.taskId ? 'Syncing...' : 'Sync with DMS'}</span>
                            </button>
                        )}
                        {selectedDelivery.taskId && selectedDelivery.taskId !== '00000000-0000-0000-0000-000000000000' ? (
                            <a
                                href={`/OpAdmin_Dashboard?taskId=${selectedDelivery.taskId}`}
                                className="dms-detail-primary-btn"
                                onClick={(e) => {
                                    if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.button === 0) {
                                        e.preventDefault();
                                        onViewTask(selectedDelivery.taskId);
                                    }
                                }}
                                style={{ textDecoration: 'none' }}
                            >
                                <span>Open STARS Task Details</span>
                                <ArrowRight size={14} />
                            </a>
                        ) : (
                            <span className="dms-detail-order-tag" style={{ alignSelf: 'center' }}>
                                Pre-Delivery Pending
                            </span>
                        )}
                    </div>
                </div>

                {/* ── Hero Status Card ── */}
                <div className="dms-detail-hero-card">
                    <div className="dms-detail-hero-main">
                        <div className="dms-detail-hero-icon">
                            <Truck size={24} />
                        </div>
                        <div className="dms-detail-hero-content">
                            <div className="dms-detail-hero-title-row">
                                <h3 className="dms-detail-hero-title">Live Delivery Tracker</h3>
                                {getStatusPill(selectedDelivery.dmsStatus, selectedDelivery.syncStatus)}
                            </div>
                            <div className="dms-detail-hero-pills">
                                <div className="dms-detail-waybill-pill">
                                    <span className="dms-detail-pill-label">WAYBILL:</span>
                                    <span className="dms-detail-pill-code">{selectedDelivery.dmsWaybillNo || 'Pending Creation'}</span>
                                    {selectedDelivery.dmsWaybillNo && (
                                        <button
                                            type="button"
                                            className="dms-detail-copy-btn"
                                            onClick={() => handleCopy(selectedDelivery.dmsWaybillNo!)}
                                            title="Copy Waybill"
                                        >
                                            {copiedWaybill === selectedDelivery.dmsWaybillNo ? (
                                                <Check size={11} color="#059669" />
                                            ) : (
                                                <Copy size={11} />
                                            )}
                                            <span>{copiedWaybill === selectedDelivery.dmsWaybillNo ? 'Copied' : 'Copy'}</span>
                                        </button>
                                    )}
                                </div>

                                {(selectedDelivery.taskNumber || selectedDelivery.taskReferenceNumber) && (
                                    <span className="dms-detail-task-tag">
                                        STARS #{selectedDelivery.taskNumber || selectedDelivery.taskReferenceNumber}
                                    </span>
                                )}

                                {selectedDelivery.dmsOrderId && (
                                    <span className="dms-detail-order-tag">
                                        DMS Order #{selectedDelivery.dmsOrderId}
                                    </span>
                                )}
                            </div>
                        </div>
                    </div>

                    <div className="dms-detail-hero-pulse-wrap">
                        {isCancelled ? (
                            <>
                                <span className="dms-detail-pulse-beacon cancelled" />
                                <span className="dms-detail-pulse-text cancelled">Delivery Cancelled</span>
                            </>
                        ) : isFailed ? (
                            <>
                                <span className="dms-detail-pulse-beacon failed" />
                                <span className="dms-detail-pulse-text failed">Delivery Failed</span>
                            </>
                        ) : (
                            <>
                                <span className="dms-detail-pulse-beacon" />
                                <span className="dms-detail-pulse-text">Live DMS Dispatch Active</span>
                            </>
                        )}
                    </div>
                </div>

                {/* ── Milestone Tracker / Terminal Status Card ── */}
                {isCancelled ? (
                    <div className="dms-detail-stepper-card dms-detail-terminal-card dms-detail-cancelled-card" data-testid="dms-terminal-cancelled-view">
                        <div className="dms-detail-stepper-header">
                            <div className="dms-detail-header-left">
                                <h4 className="dms-detail-section-title">Delivery Status: Cancelled</h4>
                                <span className="dms-detail-stepper-subtitle">Shipment was cancelled in DMS and delivery progression has been terminated.</span>
                            </div>
                            <span className="dms-detail-terminal-pill cancelled" data-testid="dms-detail-cancelled-pill">
                                <XCircle size={13} strokeWidth={2.5} /> Cancelled in DMS
                            </span>
                        </div>

                        {/* Prominent Cancellation Banner */}
                        <div className="dms-terminal-hero-banner cancelled">
                            <div className="dms-terminal-banner-icon-box cancelled">
                                <XCircle size={28} strokeWidth={2.2} />
                            </div>
                            <div className="dms-terminal-banner-content">
                                <div className="dms-terminal-banner-header">
                                    <span className="dms-terminal-banner-title">Delivery Order Cancelled</span>
                                    <span className="dms-terminal-banner-badge cancelled">Lifecycle Terminated</span>
                                </div>
                                <p className="dms-terminal-banner-text">
                                    This logistical dispatch has been marked as cancelled. No further courier route progression, parcel movement, or delivery confirmation will take place.
                                </p>
                                {selectedDelivery.dmsFailureReason && (
                                    <div className="dms-terminal-reason-callout cancelled" data-testid="dms-cancelled-reason">
                                        <strong className="dms-terminal-reason-label">Cancellation Rationale:</strong>
                                        <span className="dms-terminal-reason-text">{selectedDelivery.dmsFailureReason}</span>
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* Milestone Lifecycle Termination Timeline */}
                        <div className="dms-terminal-lifecycle-section">
                            <div className="dms-terminal-lifecycle-header">
                                <span className="dms-terminal-lifecycle-title">Lifecycle Milestone Termination Point</span>
                                <span className="dms-terminal-lifecycle-desc">
                                    Halted at <strong>{journeySteps[Math.min(activeIdx, 6)].title}</strong> — Subsequent stages voided
                                </span>
                            </div>
                            <div className="dms-detail-stepper-track-wrap">
                                <div className="dms-detail-stepper-inner">
                                    <div className="dms-detail-stepper-track cancelled">
                                        <div
                                            className="dms-detail-stepper-progress cancelled"
                                            style={{ width: `${(Math.max(0, activeIdx) / (journeySteps.length - 1)) * 100}%` }}
                                        />
                                    </div>
                                    <div className="dms-detail-stepper">
                                        {journeySteps.map((step, idx) => {
                                            const isPassed = idx < activeIdx;
                                            const isHaltedAt = idx === activeIdx;
                                            const isVoided = idx > activeIdx;

                                            return (
                                                <div
                                                    key={idx}
                                                    className={`dms-detail-step terminal-step ${isPassed ? 'terminal-passed' : ''} ${isHaltedAt ? 'terminal-halted cancelled' : ''} ${isVoided ? 'terminal-voided' : ''}`}
                                                >
                                                    <div className="dms-detail-step-dot">
                                                        {isPassed ? (
                                                            <Check size={15} strokeWidth={2.8} />
                                                        ) : isHaltedAt ? (
                                                            <X size={16} strokeWidth={2.8} />
                                                        ) : (
                                                            <span>{idx + 1}</span>
                                                        )}
                                                    </div>
                                                    <div className="dms-detail-step-text">
                                                        <span className="dms-detail-step-title">{step.title}</span>
                                                        <span className="dms-detail-step-desc">{isHaltedAt ? 'Cancelled Here' : isVoided ? 'Voided' : step.desc}</span>
                                                        {isHaltedAt && (
                                                            <span className="dms-detail-step-badge terminal-badge cancelled">Cancelled</span>
                                                        )}
                                                        {isVoided && (
                                                            <span className="dms-detail-step-badge terminal-badge voided">Not Reached</span>
                                                        )}
                                                        {isPassed && (
                                                            <span className="dms-detail-step-badge terminal-badge passed">Passed</span>
                                                        )}
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>
                            </div>
                        </div>

                        {/* Comprehensive Operational Insights & Actions */}
                        <div className="dms-terminal-meta-grid">
                            <div className="dms-terminal-meta-card">
                                <div className="dms-terminal-meta-header">
                                    <Info size={14} className="dms-terminal-meta-icon" />
                                    <h6>Operational Task Status</h6>
                                </div>
                                <p className="dms-terminal-meta-body">
                                    {selectedDelivery.taskId && selectedDelivery.taskId !== '00000000-0000-0000-0000-000000000000'
                                        ? 'The primary STARS operational task remains intact. Dispatchers and coordinators can update task assignments, re-issue waybills, or review audit remarks.'
                                        : 'Unlinked DMS shipment cancelled prior to STARS task assignment. No operational task modification is required.'}
                                </p>
                                {selectedDelivery.taskId && selectedDelivery.taskId !== '00000000-0000-0000-0000-000000000000' && (
                                    <button
                                        type="button"
                                        className="dms-terminal-link-btn"
                                        onClick={() => onViewTask(selectedDelivery.taskId)}
                                    >
                                        <span>Open Associated Task in STARS</span>
                                        <ArrowRight size={13} />
                                    </button>
                                )}
                            </div>

                            <div className="dms-terminal-meta-card">
                                <div className="dms-terminal-meta-header">
                                    <Clock size={14} className="dms-terminal-meta-icon" />
                                    <h6>Telemetry & Sync Log</h6>
                                </div>
                                <div className="dms-terminal-meta-list">
                                    <div className="dms-terminal-meta-row">
                                        <span className="dms-terminal-row-label">Waybill:</span>
                                        <span className="dms-terminal-row-val">{selectedDelivery.dmsWaybillNo || 'Not Assigned'}</span>
                                    </div>
                                    <div className="dms-terminal-meta-row">
                                        <span className="dms-terminal-row-label">Last Logged Sync:</span>
                                        <span className="dms-terminal-row-val">
                                            {selectedDelivery.dmsLastSyncedAt
                                                ? new Date(selectedDelivery.dmsLastSyncedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
                                                : 'Recent'}
                                        </span>
                                    </div>
                                    <div className="dms-terminal-meta-row">
                                        <span className="dms-terminal-row-label">Assigned Courier:</span>
                                        <span className="dms-terminal-row-val">{selectedDelivery.courierFullName || 'Unassigned / Auto Pool'}</span>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                ) : isFailed ? (
                    <div className="dms-detail-stepper-card dms-detail-terminal-card dms-detail-failed-card" data-testid="dms-terminal-failed-view">
                        <div className="dms-detail-stepper-header">
                            <div className="dms-detail-header-left">
                                <h4 className="dms-detail-section-title">Delivery Status: Failed</h4>
                                <span className="dms-detail-stepper-subtitle">Courier was unable to fulfill delivery; exception reported in DMS.</span>
                            </div>
                            <span className="dms-detail-terminal-pill failed" data-testid="dms-detail-failed-pill">
                                <AlertCircle size={13} strokeWidth={2.5} /> Delivery Failed
                            </span>
                        </div>

                        {/* Prominent Failure Banner */}
                        <div className="dms-terminal-hero-banner failed">
                            <div className="dms-terminal-banner-icon-box failed">
                                <AlertCircle size={28} strokeWidth={2.2} />
                            </div>
                            <div className="dms-terminal-banner-content">
                                <div className="dms-terminal-banner-header">
                                    <span className="dms-terminal-banner-title">Delivery Attempt Failed</span>
                                    <span className="dms-terminal-banner-badge failed">Exception Logged</span>
                                </div>
                                <p className="dms-terminal-banner-text">
                                    The delivery attempt could not be completed. Check the reported failure rationale below and coordinate next steps with dispatch or the recipient.
                                </p>
                                <div className="dms-terminal-reason-callout failed" data-testid="dms-failed-reason">
                                    <strong className="dms-terminal-reason-label">Failure / Exception Reason:</strong>
                                    <span className="dms-terminal-reason-text">
                                        {selectedDelivery.dmsFailureReason || 'Courier was unable to complete the delivery attempt (e.g. consignee unavailable, invalid destination address, or package rejected).'}
                                    </span>
                                </div>
                            </div>
                        </div>

                        {/* Milestone Lifecycle Failure Timeline */}
                        <div className="dms-terminal-lifecycle-section">
                            <div className="dms-terminal-lifecycle-header">
                                <span className="dms-terminal-lifecycle-title">Lifecycle Milestone Exception Point</span>
                                <span className="dms-terminal-lifecycle-desc">
                                    Interrupted at <strong>{journeySteps[Math.min(activeIdx, 6)].title}</strong> — Delivery unconfirmed
                                </span>
                            </div>
                            <div className="dms-detail-stepper-track-wrap">
                                <div className="dms-detail-stepper-inner">
                                    <div className="dms-detail-stepper-track failed">
                                        <div
                                            className="dms-detail-stepper-progress failed"
                                            style={{ width: `${(Math.max(0, activeIdx) / (journeySteps.length - 1)) * 100}%` }}
                                        />
                                    </div>
                                    <div className="dms-detail-stepper">
                                        {journeySteps.map((step, idx) => {
                                            const isPassed = idx < activeIdx;
                                            const isFailedAt = idx === activeIdx;
                                            const isUnreached = idx > activeIdx;

                                            return (
                                                <div
                                                    key={idx}
                                                    className={`dms-detail-step terminal-step ${isPassed ? 'terminal-passed' : ''} ${isFailedAt ? 'terminal-halted failed' : ''} ${isUnreached ? 'terminal-voided' : ''}`}
                                                >
                                                    <div className="dms-detail-step-dot">
                                                        {isPassed ? (
                                                            <Check size={15} strokeWidth={2.8} />
                                                        ) : isFailedAt ? (
                                                            <AlertCircle size={16} strokeWidth={2.8} />
                                                        ) : (
                                                            <span>{idx + 1}</span>
                                                        )}
                                                    </div>
                                                    <div className="dms-detail-step-text">
                                                        <span className="dms-detail-step-title">{step.title}</span>
                                                        <span className="dms-detail-step-desc">{isFailedAt ? 'Failed Here' : isUnreached ? 'Not Completed' : step.desc}</span>
                                                        {isFailedAt && (
                                                            <span className="dms-detail-step-badge terminal-badge failed">Failed</span>
                                                        )}
                                                        {isUnreached && (
                                                            <span className="dms-detail-step-badge terminal-badge voided">Incomplete</span>
                                                        )}
                                                        {isPassed && (
                                                            <span className="dms-detail-step-badge terminal-badge passed">Passed</span>
                                                        )}
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>
                            </div>
                        </div>

                        {/* Comprehensive Operational Insights & Actions */}
                        <div className="dms-terminal-meta-grid">
                            <div className="dms-terminal-meta-card">
                                <div className="dms-terminal-meta-header">
                                    <AlertTriangle size={14} className="dms-terminal-meta-icon" />
                                    <h6>Recommended Dispatch Actions</h6>
                                </div>
                                <p className="dms-terminal-meta-body">
                                    Contact the recipient to confirm address and availability, or schedule a re-delivery attempt with the assigned driver.
                                </p>
                                {selectedDelivery.taskId && selectedDelivery.taskId !== '00000000-0000-0000-0000-000000000000' && (
                                    <button
                                        type="button"
                                        className="dms-terminal-link-btn"
                                        onClick={() => onViewTask(selectedDelivery.taskId)}
                                    >
                                        <span>Open Task & Update Notes in STARS</span>
                                        <ArrowRight size={13} />
                                    </button>
                                )}
                            </div>

                            <div className="dms-terminal-meta-card">
                                <div className="dms-terminal-meta-header">
                                    <Clock size={14} className="dms-terminal-meta-icon" />
                                    <h6>Exception Telemetry</h6>
                                </div>
                                <div className="dms-terminal-meta-list">
                                    <div className="dms-terminal-meta-row">
                                        <span className="dms-terminal-row-label">Waybill:</span>
                                        <span className="dms-terminal-row-val">{selectedDelivery.dmsWaybillNo || 'Not Assigned'}</span>
                                    </div>
                                    <div className="dms-terminal-meta-row">
                                        <span className="dms-terminal-row-label">Failure Logged At:</span>
                                        <span className="dms-terminal-row-val">
                                            {selectedDelivery.dmsLastSyncedAt
                                                ? new Date(selectedDelivery.dmsLastSyncedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
                                                : 'Recent'}
                                        </span>
                                    </div>
                                    <div className="dms-terminal-meta-row">
                                        <span className="dms-terminal-row-label">Assigned Courier:</span>
                                        <span className="dms-terminal-row-val">{selectedDelivery.courierFullName || 'Unassigned / Auto Pool'}</span>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                ) : (
                    <div className="dms-detail-stepper-card">
                        <div className="dms-detail-stepper-header">
                            <h4 className="dms-detail-section-title">Delivery Journey & Milestone Progression</h4>
                            <span className="dms-detail-stepper-summary">
                                Stage {isDelivered ? 6 : Math.min(activeIdx + 1, 6)} of 6: <strong>{formatDeliveryStatus(selectedDelivery.dmsStatus)}</strong>
                            </span>
                        </div>

                        <div className="dms-detail-stepper-track-wrap">
                            <div className="dms-detail-stepper-inner">
                            <div className="dms-detail-stepper-track">
                                <div
                                    className="dms-detail-stepper-progress"
                                    style={{ width: `${progressPct}%` }}
                                />
                            </div>

                            <div className="dms-detail-stepper">
                                {journeySteps.map((step, idx) => {
                                    const isDone = isDelivered ? true : idx < activeIdx;
                                    const isCurrent = !isDelivered && idx === activeIdx;
                                    const isUpcoming = idx > activeIdx;

                                    return (
                                        <div
                                            key={idx}
                                            className={`dms-detail-step ${isDone ? 'done' : ''} ${isCurrent ? 'current' : ''} ${isUpcoming ? 'upcoming' : ''}`}
                                        >
                                            <div className="dms-detail-step-dot">
                                                {isDone ? (
                                                    <Check size={16} strokeWidth={2.8} />
                                                ) : isCurrent ? (
                                                    <Clock size={16} strokeWidth={2.5} />
                                                ) : (
                                                    <span>{idx + 1}</span>
                                                )}
                                            </div>
                                            <div className="dms-detail-step-text">
                                                <span className="dms-detail-step-title">{step.title}</span>
                                                <span className="dms-detail-step-desc">{step.desc}</span>
                                                {isCurrent && (
                                                    <span className="dms-detail-step-badge current">In Progress</span>
                                                )}
                                                {isDone && (
                                                    <span className="dms-detail-step-badge done">Completed</span>
                                                )}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                            </div>
                        </div>
                    </div>
                )}

                {/* ── Failure / Exception Alert if Any (non-terminal) ── */}
                {!isCancelled && !isFailed && !isDelivered && selectedDelivery.dmsFailureReason && (
                    <div className="dms-detail-alert-box">
                        <AlertCircle size={18} className="dms-detail-alert-icon" />
                        <div>
                            <strong className="dms-detail-alert-title">Delivery Issue / Exception Reported:</strong>
                            <p className="dms-detail-alert-msg">{selectedDelivery.dmsFailureReason}</p>
                        </div>
                    </div>
                )}

                {/* ── Comprehensive Details Grid (3 Polished Cards) ── */}
                <div className="dms-detail-grid">
                    {/* Card 1: Recipient & Destination */}
                    <div className="dms-detail-card">
                        <div className="dms-detail-card-header">
                            <MapPin size={16} className="dms-detail-card-icon" />
                            <h5>Recipient & Destination</h5>
                        </div>
                        <div className="dms-detail-card-body">
                            <div className="dms-detail-row">
                                <span className="dms-detail-label">Recipient Name</span>
                                <span className="dms-detail-val dms-detail-val-highlight">{selectedDelivery.recipientName || '—'}</span>
                            </div>
                            <div className="dms-detail-row">
                                <span className="dms-detail-label">Contact Number</span>
                                <span className="dms-detail-val">{selectedDelivery.recipientContact || '—'}</span>
                            </div>
                            <div className="dms-detail-row dms-detail-row-full">
                                <span className="dms-detail-label">Delivery Destination</span>
                                <span className="dms-detail-val dms-detail-addr">
                                    <MapPin size={13} style={{ flexShrink: 0, color: 'var(--primary, #00A99D)' }} />
                                    <span>
                                        {selectedDelivery.deliveryAddress || '—'}
                                        {selectedDelivery.area && <strong style={{ marginLeft: 4 }}>({selectedDelivery.area})</strong>}
                                    </span>
                                </span>
                            </div>
                            {selectedDelivery.packageDescription && (
                                <div className="dms-detail-row dms-detail-row-full">
                                    <span className="dms-detail-label">Package Description</span>
                                    <span className="dms-detail-val">{selectedDelivery.packageDescription}</span>
                                </div>
                            )}
                            {selectedDelivery.specialInstructions && (
                                <div className="dms-detail-row dms-detail-row-full">
                                    <span className="dms-detail-label">Special Delivery Instructions</span>
                                    <span className="dms-detail-val dms-detail-instructions">{selectedDelivery.specialInstructions}</span>
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Card 2: Logistics & Dispatch Operations */}
                    <div className="dms-detail-card">
                        <div className="dms-detail-card-header">
                            <Truck size={16} className="dms-detail-card-icon" />
                            <h5>Logistics & Carrier Operations</h5>
                        </div>
                        <div className="dms-detail-card-body">
                            <div className="dms-detail-row">
                                <span className="dms-detail-label">Assigned Courier</span>
                                <span className="dms-detail-val">
                                    {(() => {
                                        const resolvedFullName = (() => {
                                            const rawName = selectedDelivery.courierFullName;
                                            const empId = selectedDelivery.courierEmployeeId;
                                            if (rawName && rawName.trim() && (!empId || rawName.trim().toLowerCase() !== empId.trim().toLowerCase()) && rawName.trim().toLowerCase() !== 'unassigned') {
                                                return rawName;
                                            }
                                            const matched = deliveries.find(d =>
                                                (empId && d.courierEmployeeId === empId && d.courierFullName && d.courierFullName !== d.courierEmployeeId) ||
                                                (selectedDelivery.dmsWaybillNo && d.dmsWaybillNo === selectedDelivery.dmsWaybillNo && d.courierFullName)
                                            );
                                            return matched?.courierFullName || rawName;
                                        })();
                                        const driverInfo = formatDriverDisplay(resolvedFullName, selectedDelivery.courierEmployeeId, selectedDelivery.courierIsActive);
                                        const pairedInfo = formatDriverDisplayShared(resolvedFullName, selectedDelivery.courierEmployeeId, selectedDelivery.courierIsActive, { layout: 'id-first' });
                                        const nameOnlyInfo = formatDriverDisplayShared(resolvedFullName, selectedDelivery.courierEmployeeId, selectedDelivery.courierIsActive, { layout: 'name-only' });
                                        if (driverInfo.displayText === 'Unassigned' && !selectedDelivery.courierEmployeeId) {
                                            return <span style={{ color: 'var(--text-muted)' }}>Auto-assigned by DMS pool</span>;
                                        }
                                        return (
                                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                                <span className="dms-detail-driver-badge">
                                                    <span className="dms-name-only-driver-text">{nameOnlyInfo.displayText}</span>
                                                    <span className="dms-paired-driver-text" style={{ display: 'none' }}>{pairedInfo.displayText}</span>
                                                    <span className="dms-legacy-driver-text" style={{ display: 'none' }}>{driverInfo.displayText}</span>
                                                </span>
                                                {driverInfo.isInactive && (
                                                    <span className="tv-driver-inactive-badge" title="Driver account is inactive" style={{ fontSize: 10, padding: '1px 5px' }}>
                                                        [Inactive]
                                                    </span>
                                                )}
                                            </span>
                                        );
                                    })()}
                                </span>
                            </div>
                            <div className="dms-detail-row" data-testid="dms-detail-task-type">
                                <span className="dms-detail-label">Task Type</span>
                                <span className="dms-detail-val">{selectedDelivery.taskType || 'Standard Delivery'}</span>
                            </div>
                            <div className="dms-detail-row" data-testid="dms-detail-package-type">
                                <span className="dms-detail-label">Package Type</span>
                                <span className="dms-detail-val">{selectedDelivery.packageType || 'Parcel'}</span>
                            </div>
                            <div className="dms-detail-row" data-testid="dms-detail-weight">
                                <span className="dms-detail-label">Weight</span>
                                <span className="dms-detail-val">{selectedDelivery.weight || '—'}</span>
                            </div>
                            <div className="dms-detail-row" data-testid="dms-detail-item-count">
                                <span className="dms-detail-label">Item Count</span>
                                <span className="dms-detail-val">
                                    {selectedDelivery.itemCount ? `${selectedDelivery.itemCount} item(s)` : '1 item'}
                                </span>
                            </div>
                            {(selectedDelivery.expectedDelivery || selectedDelivery.expectedDeliveryDate) && (
                                <div className="dms-detail-row" data-testid="dms-detail-expected-delivery">
                                    <span className="dms-detail-label">Expected Delivery</span>
                                    <span className="dms-detail-val" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                        <Calendar size={12} color="var(--primary, #00A99D)" />
                                        {formatDateOnly(selectedDelivery.expectedDeliveryDate || selectedDelivery.expectedDelivery)}
                                    </span>
                                </div>
                            )}
                            <div className="dms-detail-row">
                                <span className="dms-detail-label">Linked STARS Task</span>
                                <span className="dms-detail-val">
                                    {selectedDelivery.taskId && selectedDelivery.taskId !== '00000000-0000-0000-0000-000000000000' ? (
                                        <a
                                            href={`/OpAdmin_Dashboard?taskId=${selectedDelivery.taskId}`}
                                            className="dms-detail-inline-task-btn"
                                            onClick={(e) => {
                                                if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.button === 0) {
                                                    e.preventDefault();
                                                    onViewTask(selectedDelivery.taskId);
                                                }
                                            }}
                                            style={{ textDecoration: 'none' }}
                                        >
                                            <span>{selectedDelivery.taskTitle}</span>
                                            <ExternalLink size={11} />
                                        </a>
                                    ) : (
                                        <span style={{ color: 'var(--text-muted)' }}>Pending Operational Task Creation</span>
                                    )}
                                </span>
                            </div>
                            {selectedDelivery.senderAddress && (
                                <div className="dms-detail-row dms-detail-row-full">
                                    <span className="dms-detail-label">Sender Pickup Address</span>
                                    <span className="dms-detail-val">{selectedDelivery.senderAddress}</span>
                                </div>
                            )}
                            {selectedDelivery.clientName && (
                                <div className="dms-detail-row" data-testid="dms-detail-client">
                                    <span className="dms-detail-label">Client</span>
                                    <span className="dms-detail-val">
                                        {selectedDelivery.clientName}
                                        {selectedDelivery.clientType ? ` (${selectedDelivery.clientType})` : ''}
                                    </span>
                                </div>
                            )}
                            {selectedDelivery.route && (
                                <div className="dms-detail-row" data-testid="dms-detail-route">
                                    <span className="dms-detail-label">Route</span>
                                    <span className="dms-detail-val">{selectedDelivery.route}</span>
                                </div>
                            )}
                            <div className="dms-detail-row">
                                <span className="dms-detail-label">Fulfillment Channel</span>
                                <span className="dms-detail-val">DMS Express Dispatch</span>
                            </div>
                            <div className="dms-detail-row">
                                <span className="dms-detail-label">Created At</span>
                                <span className="dms-detail-val">
                                    {selectedDelivery.createdAt ? new Date(selectedDelivery.createdAt).toLocaleString() : '—'}
                                </span>
                            </div>
                            {selectedDelivery.updatedAt && (
                                <div className="dms-detail-row" data-testid="dms-detail-updated-at">
                                    <span className="dms-detail-label">Last Updated</span>
                                    <span className="dms-detail-val">
                                        {new Date(selectedDelivery.updatedAt).toLocaleString()}
                                    </span>
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Card 3: Real-Time Telemetry & Tracking */}
                    <div className="dms-detail-card">
                        <div className="dms-detail-card-header">
                            <Activity size={16} className="dms-detail-card-icon" />
                            <h5>Live Telemetry & Tracking</h5>
                        </div>
                        <div className="dms-detail-card-body">
                            <div className="dms-detail-row">
                                <span className="dms-detail-label">Current Status</span>
                                <span className="dms-detail-val">
                                    <strong>{formatDeliveryStatus(selectedDelivery.dmsStatus)}</strong>
                                    {selectedDelivery.dmsRawStatus && formatDeliveryStatus(selectedDelivery.dmsRawStatus) !== formatDeliveryStatus(selectedDelivery.dmsStatus) && (
                                        <span style={{ fontSize: 11, color: 'var(--text-secondary)', marginLeft: 4 }}>
                                            ({selectedDelivery.dmsRawStatus})
                                        </span>
                                    )}
                                </span>
                            </div>
                            <div className="dms-detail-row">
                                <span className="dms-detail-label">Cloud Sync State</span>
                                <span className="dms-detail-val">
                                    <span className={`dms-sync-badge ${selectedDelivery.syncStatus?.toLowerCase() || ''}`}>
                                        {selectedDelivery.syncStatus || 'Synced'}
                                    </span>
                                </span>
                            </div>
                            <div className="dms-detail-row dms-detail-row-full">
                                <span className="dms-detail-label">Live GPS Coordinates</span>
                                <span className="dms-detail-val">
                                    {selectedDelivery.dmsLatitude && selectedDelivery.dmsLongitude ? (
                                        <a
                                            href={`https://www.google.com/maps?q=${selectedDelivery.dmsLatitude},${selectedDelivery.dmsLongitude}`}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="dms-detail-gps-link"
                                        >
                                            <Navigation size={13} />
                                            <span>{selectedDelivery.dmsLatitude.toFixed(4)}, {selectedDelivery.dmsLongitude.toFixed(4)}</span>
                                            <ExternalLink size={12} />
                                        </a>
                                    ) : (
                                        <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>No GPS ping recorded</span>
                                    )}
                                </span>
                            </div>
                            <div className="dms-detail-row dms-detail-row-full">
                                <span className="dms-detail-label">Last Synced Ping</span>
                                <span className="dms-detail-val">
                                    {selectedDelivery.dmsLastSyncedAt ? (
                                        <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                            <Clock size={12} color="var(--sidebar-text)" />
                                            {new Date(selectedDelivery.dmsLastSyncedAt).toLocaleString()}
                                        </span>
                                    ) : '—'}
                                </span>
                            </div>
                        </div>
                    </div>

                    {/* Card 4: Proof of Delivery (POD) */}
                    <div className="dms-detail-card dms-pod-card" data-testid="dms-pod-card">
                        <div className="dms-detail-card-header">
                            <FileCheck size={16} className="dms-detail-card-icon" />
                            <h5>Proof of Delivery (POD)</h5>
                        </div>
                        <div className="dms-detail-card-body">
                            {podLoading ? (
                                <div className="dms-pod-loading" data-testid="dms-pod-loading">
                                    <div className="dms-spinner" />
                                    <span>Retrieving proof of delivery document...</span>
                                </div>
                            ) : effectivePod ? (
                                <div className="dms-pod-content" data-testid="dms-pod-content">
                                    <div className="dms-pod-preview-wrapper">
                                        {(() => {
                                            const isImage = isImageFile(effectivePod.fileName, effectivePod.fileType || effectivePod.contentType);
                                            const isPdf = isPdfFile(effectivePod.fileName, effectivePod.fileType || effectivePod.contentType);
                                            const podDisplayUrl = podPreviewUrl || effectivePod.fileUrl || effectivePod.podUrl || effectivePod.downloadUrl;

                                            if (isImage && !podImageError) {
                                                return (
                                                    <div
                                                        className="dms-pod-thumbnail-wrapper"
                                                        onClick={handleOpenPodPreview}
                                                        title="Click to preview POD image"
                                                        role="button"
                                                        tabIndex={0}
                                                        onKeyDown={(e) => {
                                                            if (e.key === 'Enter' || e.key === ' ') {
                                                                e.preventDefault();
                                                                handleOpenPodPreview();
                                                            }
                                                        }}
                                                    >
                                                        <img
                                                            src={podDisplayUrl}
                                                            alt="Proof of Delivery thumbnail"
                                                            className="dms-pod-thumbnail-img"
                                                            onError={() => setPodImageError(true)}
                                                        />
                                                        <div className="dms-pod-thumbnail-overlay">
                                                            <Eye size={18} />
                                                            <span>View Preview</span>
                                                        </div>
                                                    </div>
                                                );
                                            }

                                            if (isPdf) {
                                                return (
                                                    <div
                                                        className="dms-pod-pdf-preview"
                                                        onClick={handleOpenPodPreview}
                                                        title="Click to preview PDF document"
                                                        role="button"
                                                        tabIndex={0}
                                                        onKeyDown={(e) => {
                                                            if (e.key === 'Enter' || e.key === ' ') {
                                                                e.preventDefault();
                                                                handleOpenPodPreview();
                                                            }
                                                        }}
                                                    >
                                                        <FileText size={36} color="var(--primary, #00A99D)" />
                                                        <span className="dms-pod-pdf-filename">{effectivePod.fileName || 'POD Document.pdf'}</span>
                                                        <div className="dms-pod-thumbnail-overlay">
                                                            <Eye size={18} />
                                                            <span>View PDF</span>
                                                        </div>
                                                    </div>
                                                );
                                            }

                                            return (
                                                <div className="dms-pod-doc-icon-preview">
                                                    <FileCheck size={36} color="var(--primary, #00A99D)" />
                                                    <span className="dms-pod-pdf-filename">{effectivePod.fileName || 'Delivery Receipt'}</span>
                                                </div>
                                            );
                                        })()}
                                    </div>

                                    <div className="dms-pod-meta-grid">
                                        <div className="dms-detail-row">
                                            <span className="dms-detail-label">File Name</span>
                                            <span className="dms-detail-val dms-pod-filename" title={effectivePod.fileName || 'POD Document'}>
                                                {effectivePod.fileName || 'POD Document'}
                                            </span>
                                        </div>
                                        <div className="dms-detail-row">
                                            <span className="dms-detail-label">File Type</span>
                                            <span className="dms-detail-val">{effectivePod.contentType || 'image/jpeg'}</span>
                                        </div>
                                        {effectivePod.fileSize != null && effectivePod.fileSize > 0 && (
                                            <div className="dms-detail-row">
                                                <span className="dms-detail-label">File Size</span>
                                                <span className="dms-detail-val">{formatFileSize(effectivePod.fileSize)}</span>
                                            </div>
                                        )}
                                        <div className="dms-detail-row">
                                            <span className="dms-detail-label">Uploaded At</span>
                                            <span className="dms-detail-val">
                                                {effectivePod.uploadedAt ? new Date(effectivePod.uploadedAt).toLocaleString() : '—'}
                                            </span>
                                        </div>
                                        {effectivePod.uploadedByName && (
                                            <div className="dms-detail-row">
                                                <span className="dms-detail-label">Uploaded By</span>
                                                <span className="dms-detail-val">{effectivePod.uploadedByName}</span>
                                            </div>
                                        )}
                                    </div>

                                    <div className="dms-pod-actions-row">
                                        <button
                                            type="button"
                                            className="dms-btn-action dms-pod-view-btn"
                                            data-testid="dms-pod-view-btn"
                                            onClick={handleOpenPodPreview}
                                            title="Preview Proof of Delivery"
                                        >
                                            <Eye size={13} />
                                            <span>Full Preview</span>
                                        </button>
                                        <button
                                            type="button"
                                            className="dms-btn-action dms-pod-download-btn"
                                            data-testid="dms-pod-download-btn"
                                            onClick={handleDownloadPod}
                                            disabled={podDownloading}
                                            title="Download Proof of Delivery Document"
                                        >
                                            <Download size={13} className={podDownloading ? 'spin' : ''} />
                                            <span>{podDownloading ? 'Downloading...' : 'Download File'}</span>
                                        </button>
                                    </div>
                                </div>
                            ) : (
                                <div className="dms-pod-empty" data-testid="dms-pod-empty">
                                    <FileCheck size={28} className="dms-pod-empty-icon" />
                                    <p className="dms-pod-empty-title">No Proof of Delivery Attached</p>
                                    <p className="dms-pod-empty-sub">
                                        The courier has not uploaded a digital POD signature or delivery photo yet. Once the courier completes delivery on DMS and uploads the POD, it will automatically reflect here.
                                    </p>
                                </div>
                            )}
                        </div>
                    </div>
                </div>

                {/* POD Full Preview Modal */}
                {showPodModal && effectivePod && (
                    <div
                        className="dms-modal-overlay dms-pod-preview-overlay"
                        data-testid="dms-pod-preview-modal"
                        onClick={() => setShowPodModal(false)}
                    >
                        <div
                            className="dms-modal-content dms-pod-modal-content"
                            onClick={(e) => e.stopPropagation()}
                        >
                            <div className="dms-modal-header">
                                <div className="dms-modal-title-box">
                                    <FileCheck size={18} color="var(--primary, #00A99D)" />
                                    <h4>Proof of Delivery — {effectivePod.fileName || selectedDelivery.dmsWaybillNo || 'Document'}</h4>
                                </div>
                                <button
                                    type="button"
                                    className="dms-modal-close-btn"
                                    data-testid="dms-pod-modal-close-btn"
                                    onClick={() => setShowPodModal(false)}
                                    title="Close Preview"
                                >
                                    <X size={16} />
                                </button>
                            </div>
                            <div className="dms-modal-body dms-pod-modal-body">
                                {(() => {
                                    const isImage = isImageFile(effectivePod.fileName, effectivePod.fileType || effectivePod.contentType);
                                    const isPdf = isPdfFile(effectivePod.fileName, effectivePod.fileType || effectivePod.contentType);
                                    const podDisplayUrl = podPreviewUrl || effectivePod.fileUrl || effectivePod.podUrl || effectivePod.downloadUrl;

                                    if (isImage) {
                                        return (
                                            <div className="dms-pod-modal-img-container">
                                                <img
                                                    src={podDisplayUrl}
                                                    alt="Proof of Delivery Full Preview"
                                                    className="dms-pod-modal-full-img"
                                                />
                                            </div>
                                        );
                                    }

                                    if (isPdf) {
                                        return (
                                            <div className="dms-pod-modal-pdf-container">
                                                <iframe
                                                    src={podDisplayUrl}
                                                    title="Proof of Delivery PDF Viewer"
                                                    className="dms-pod-modal-iframe"
                                                />
                                            </div>
                                        );
                                    }

                                    return (
                                        <div className="dms-pod-modal-fallback">
                                            <FileCheck size={48} color="var(--primary, #00A99D)" />
                                            <p>Preview is not supported for this file format ({effectivePod.contentType || 'unknown'}).</p>
                                            <button
                                                type="button"
                                                className="dms-btn-action dms-pod-download-btn"
                                                onClick={handleDownloadPod}
                                                disabled={podDownloading}
                                            >
                                                <Download size={13} />
                                                <span>Download to view</span>
                                            </button>
                                        </div>
                                    );
                                })()}
                            </div>
                            <div className="dms-modal-footer dms-pod-modal-footer">
                                <div className="dms-pod-modal-meta">
                                    <span>{effectivePod.fileName || 'POD Document'}</span>
                                    {effectivePod.fileSize != null && effectivePod.fileSize > 0 && (
                                        <span>({formatFileSize(effectivePod.fileSize)})</span>
                                    )}
                                </div>
                                <div className="dms-pod-modal-actions">
                                    <button
                                        type="button"
                                        className="dms-detail-footer-btn-secondary"
                                        onClick={() => setShowPodModal(false)}
                                    >
                                        Close
                                    </button>
                                    <button
                                        type="button"
                                        className="dms-detail-footer-btn-primary"
                                        onClick={handleDownloadPod}
                                        disabled={podDownloading}
                                    >
                                        <Download size={14} className={podDownloading ? 'spin' : ''} />
                                        <span>{podDownloading ? 'Downloading...' : 'Download File'}</span>
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                )}

                {/* ── Action Footer Bar ── */}
                <div className="dms-detail-footer">
                    <button
                        type="button"
                        className="dms-detail-footer-btn-secondary"
                        onClick={handleCloseTracker}
                    >
                        <ArrowLeft size={14} />
                        <span>Return to Deliveries List</span>
                    </button>
                    {selectedDelivery.taskId && selectedDelivery.taskId !== '00000000-0000-0000-0000-000000000000' ? (
                        <a
                            href={`/OpAdmin_Dashboard?taskId=${selectedDelivery.taskId}`}
                            className="dms-detail-footer-btn-primary"
                            onClick={(e) => {
                                if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.button === 0) {
                                    e.preventDefault();
                                    onViewTask(selectedDelivery.taskId);
                                }
                            }}
                            style={{ textDecoration: 'none' }}
                        >
                            <span>Open STARS Task Details</span>
                            <ArrowRight size={14} />
                        </a>
                    ) : (
                        <button
                            type="button"
                            className="dms-detail-footer-btn-primary"
                            onClick={handleCloseTracker}
                        >
                            <span>Done</span>
                        </button>
                    )}
                </div>
            </div>
        );
    }

    return (
        <div className="dms-tab-container">
            {/* ── Top Header ── */}
            <div className="dms-tab-header">
                <div className="dms-tab-title-area">
                    <div className="dms-tab-icon-box">
                        <Truck size={22} className="dms-tab-main-icon" />
                    </div>
                    <div>
                        <h2 className="dms-tab-title">Delivery Management (DMS Integration)</h2>
                        <p className="dms-tab-subtitle">
                            Real-time parcel tracking, Waybill management, and driver telemetry linked with STARS tasks.
                        </p>
                    </div>
                </div>

                <div className="dms-tab-actions">
                    {/* Download Report Button & Dropdown */}
                    <div className="dms-export-wrapper" ref={exportMenuRef}>
                        <button
                            type="button"
                            className="dms-export-btn"
                            onClick={() => setShowExportMenu(v => !v)}
                            disabled={isExporting}
                            title="Download Delivery Summary Report"
                        >
                            <Download size={13} />
                            <span>Download Report</span>
                            <ChevronDown
                                size={12}
                                style={{
                                    transform: showExportMenu ? 'rotate(180deg)' : 'none',
                                    transition: 'transform 0.15s ease',
                                }}
                            />
                        </button>

                        {showExportMenu && (
                            <div className="dms-export-dropdown">
                                <button
                                    type="button"
                                    className="dms-export-item"
                                    onClick={() => {
                                        try {
                                            setIsExporting(true);
                                            const targetList = filteredDeliveries.length > 0 ? filteredDeliveries : deliveries;
                                            const scope = filteredDeliveries.length < deliveries.length && filteredDeliveries.length > 0
                                                ? `Filtered (${filteredDeliveries.length} items)`
                                                : `All (${deliveries.length} items)`;
                                            downloadDeliveryPdfReport(targetList, performance, stats, scope);
                                            toastSuccess('Delivery summary PDF report downloaded successfully!');
                                        } catch (err) {
                                            toastError('Failed to generate PDF report.');
                                        } finally {
                                            setIsExporting(false);
                                            setShowExportMenu(false);
                                        }
                                    }}
                                >
                                    <div className="dms-export-icon-box pdf">
                                        <FileText size={15} />
                                    </div>
                                    <div className="dms-export-text">
                                        <span className="dms-export-title">Executive PDF Report</span>
                                        <span className="dms-export-desc">Formatted document with KPIs & tables</span>
                                    </div>
                                </button>

                                <button
                                    type="button"
                                    className="dms-export-item"
                                    onClick={() => {
                                        try {
                                            setIsExporting(true);
                                            const targetList = filteredDeliveries.length > 0 ? filteredDeliveries : deliveries;
                                            const scope = filteredDeliveries.length < deliveries.length && filteredDeliveries.length > 0
                                                ? `Filtered (${filteredDeliveries.length} items)`
                                                : `All (${deliveries.length} items)`;
                                            downloadDeliveryCsvReport(targetList, performance, stats, scope);
                                            toastSuccess('Delivery summary CSV report downloaded successfully!');
                                        } catch (err) {
                                            toastError('Failed to generate CSV report.');
                                        } finally {
                                            setIsExporting(false);
                                            setShowExportMenu(false);
                                        }
                                    }}
                                >
                                    <div className="dms-export-icon-box csv">
                                        <FileText size={15} />
                                    </div>
                                    <div className="dms-export-text">
                                        <span className="dms-export-title">Spreadsheet CSV Data</span>
                                        <span className="dms-export-desc">Full shipment registry for Excel</span>
                                    </div>
                                </button>
                            </div>
                        )}
                    </div>

                    <button
                        type="button"
                        className={`dms-action-btn ${autoSync ? 'active' : ''}`}
                        onClick={() => setAutoSync(v => !v)}
                        title={autoSync ? 'Live Auto-Sync Active (every 20s)' : 'Live Auto-Sync Paused'}
                    >
                        <Activity size={13} />
                        <span>{autoSync ? 'Live Sync ON' : 'Live Sync OFF'}</span>
                    </button>
                    <button
                        type="button"
                        className="dms-action-btn dms-refresh-btn"
                        onClick={handleRefreshAll}
                        disabled={loading}
                    >
                        <RefreshCw size={13} className={loading ? 'spin' : ''} />
                        <span>Refresh</span>
                    </button>
                </div>
            </div>

            {/* ── KPI Stat Cards ── */}
            <div className="dms-kpi-grid">
                <StatusCard
                    icon={<Package size={20} strokeWidth={2.3} />}
                    variant="teal"
                    label="Total Shipments"
                    value={stats.total}
                    subtext="Linked with STARS tasks"
                />
                <StatusCard
                    icon={<Truck size={20} strokeWidth={2.3} />}
                    variant="warning"
                    label="Active in Transit"
                    value={stats.inTransit}
                    subtext="Driver on road / Out for Delivery"
                />
                <StatusCard
                    icon={<CheckCircle2 size={20} strokeWidth={2.3} />}
                    variant="success"
                    label="Delivered (POD)"
                    value={stats.delivered}
                    subtext="Proof of Delivery confirmed"
                />
                <StatusCard
                    icon={<Clock size={20} strokeWidth={2.3} />}
                    variant="teal"
                    label="On-Time Rate"
                    value={`${performance.onTimePercentage}%`}
                    subtext="DMS SLA Performance Target"
                />
            </div>

            {/* ── Delivery Analytics & Visual Graphs ── */}
            <DeliveryAnalyticsCharts
                deliveries={deliveries}
                performance={performance}
                stats={stats}
            />

            {/* ── Filters & Search ── */}
            <div className="dms-controls-bar">
                <div className="dms-search-box">
                    <Search size={15} className="dms-search-icon" />
                    <input
                        type="text"
                        placeholder="Search by Waybill, Recipient, Task, Address, Driver Name/ID..."
                        value={searchQuery}
                        onChange={e => setSearchQuery(e.target.value)}
                        className="dms-search-input"
                    />
                    {searchQuery && (
                        <button type="button" className="dms-search-clear" onClick={() => setSearchQuery('')}>
                            <X size={13} />
                        </button>
                    )}
                </div>

                <div className="dms-filter-pills">
                    {[
                        { id: 'all', label: `All (${deliveries.length})` },
                        { id: 'transit', label: `In Transit (${stats.inTransit})` },
                        { id: 'delivered', label: `Delivered (${stats.delivered})` },
                        { id: 'failed', label: `Exceptions (${stats.failed})` },
                        { id: 'pending', label: 'Pending' },
                    ].map(f => (
                        <button
                            key={f.id}
                            type="button"
                            className={`dms-filter-btn ${statusFilter === f.id ? 'active' : ''}`}
                            onClick={() => setStatusFilter(f.id)}
                        >
                            {f.label}
                        </button>
                    ))}
                </div>
            </div>

            {/* ── Shipments Table ── */}
            <div className="dms-table-container">
                {loading && deliveries.length === 0 ? (
                    <div className="dms-empty-state">
                        <Loader2 size={24} className="spin" />
                        <p>Loading delivery shipments from DMS...</p>
                    </div>
                ) : filteredDeliveries.length === 0 ? (
                    <div className="dms-empty-state">
                        <Truck size={32} style={{ opacity: 0.35, marginBottom: 8 }} />
                        <p style={{ fontWeight: 600, color: 'var(--text-primary)' }}>No delivery orders match the criteria.</p>
                        <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                            Completed tasks configured with delivery destinations automatically appear here.
                        </span>
                    </div>
                ) : (
                    <>
                        <table className="table-card-data-table dms-table">
                        <thead>
                            <tr>
                                <th>Waybill No</th>
                                <th>STARS Task</th>
                                <th>Recipient & Address</th>
                                <th>Courier / Driver</th>
                                <th>DMS Status</th>
                                <th>GPS Location</th>
                                <th>Last Ping</th>
                                <th style={{ textAlign: 'right' }}>Action</th>
                            </tr>
                        </thead>
                        <tbody>
                            {paginatedDeliveries.map((item, idx) => {
                                const hasValidTask = Boolean(item.taskId && item.taskId !== '00000000-0000-0000-0000-000000000000');
                                const rowKey = hasValidTask
                                    ? `task-${item.taskId}`
                                    : (item.dmsWaybillNo
                                        ? `wb-${item.dmsWaybillNo}`
                                        : (item.dmsOrderId
                                            ? `order-${item.dmsOrderId}`
                                            : `delivery-${idx}-${item.recipientName || 'unknown'}`));
                                return (
                                <tr
                                    key={rowKey}
                                    className="dms-table-row"
                                    tabIndex={0}
                                    role="button"
                                    aria-label={`View delivery shipment ${item.dmsWaybillNo || item.taskId || item.recipientName}`}
                                    onClick={() => setSelectedDelivery(item)}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter' || e.key === ' ') {
                                            e.preventDefault();
                                            setSelectedDelivery(item);
                                        }
                                    }}
                                    style={{ cursor: 'pointer' }}
                                >
                                    <td>
                                        {item.dmsWaybillNo ? (
                                            <div className="dms-waybill-cell">
                                                <span className="dms-waybill-text">{item.dmsWaybillNo}</span>
                                                <button
                                                    type="button"
                                                    className="dms-copy-icon-btn"
                                                    onClick={(e) => { e.stopPropagation(); handleCopy(item.dmsWaybillNo!); }}
                                                    title="Copy Waybill"
                                                >
                                                    {copiedWaybill === item.dmsWaybillNo ? (
                                                        <Check size={11} color="#059669" />
                                                    ) : (
                                                        <Copy size={11} />
                                                    )}
                                                </button>
                                            </div>
                                        ) : (
                                            <span className="dms-no-waybill">Pending Creation</span>
                                        )}
                                    </td>

                                    <td>
                                        <div className="dms-task-cell">
                                            {hasValidTask ? (
                                                <a
                                                    href={`/OpAdmin_Dashboard?taskId=${item.taskId}`}
                                                    className="dms-task-cell-link"
                                                    data-testid={`dms-tab-task-link-${item.taskId}`}
                                                    onClick={(e) => {
                                                        if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.button === 0) {
                                                            e.preventDefault();
                                                            e.stopPropagation();
                                                            onViewTask(item.taskId);
                                                        }
                                                    }}
                                                    title="Open STARS Task Details (middle-click or right-click to open in new tab)"
                                                    style={{ textDecoration: 'none', color: 'inherit', display: 'flex', flexDirection: 'column' }}
                                                >
                                                    <span className="dms-task-title" title={item.taskTitle}>{item.taskTitle}</span>
                                                    {(item.taskNumber || item.taskReferenceNumber) && (
                                                        <span className="dms-task-ref">#{item.taskNumber || item.taskReferenceNumber}</span>
                                                    )}
                                                </a>
                                            ) : (
                                                <div style={{ display: 'flex', flexDirection: 'column' }}>
                                                    <span className="dms-task-title" title={item.taskTitle}>{item.taskTitle || `[DMS Pre-Delivery] ${item.recipientName}`}</span>
                                                    <span className="dms-no-waybill" style={{ fontSize: 11, color: '#d97706' }}>Pending Creation</span>
                                                </div>
                                            )}
                                        </div>
                                    </td>

                                    <td>
                                        <div className="dms-recipient-cell">
                                            <span className="dms-recipient-name">{item.recipientName}</span>
                                            <span className="dms-recipient-addr" title={item.deliveryAddress}>
                                                <MapPin size={10} style={{ flexShrink: 0 }} />
                                                {item.deliveryAddress}
                                                {item.area && <strong style={{ marginLeft: 2 }}>({item.area})</strong>}
                                            </span>
                                        </div>
                                    </td>

                                    <td>
                                        {(() => {
                                            const driverInfo = formatDriverDisplay(item.courierFullName, item.courierEmployeeId, item.courierIsActive);
                                            const pairedInfo = formatDriverDisplayShared(item.courierFullName, item.courierEmployeeId, item.courierIsActive, { layout: 'id-first' });
                                            const nameOnlyInfo = formatDriverDisplayShared(item.courierFullName, item.courierEmployeeId, item.courierIsActive, { layout: 'name-only' });
                                            if (driverInfo.displayText === 'Unassigned' && !item.courierEmployeeId) {
                                                return <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>Auto / Pool</span>;
                                            }
                                            return (
                                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                                    <span className="dms-driver-badge" data-testid="dms-courier-name">
                                                        <span className="dms-name-only-driver-text">{nameOnlyInfo.displayText}</span>
                                                        <span className="dms-paired-driver-text">{pairedInfo.displayText}</span>
                                                        <span className="dms-legacy-driver-text" style={{ display: 'none' }}>{driverInfo.displayText}</span>
                                                    </span>
                                                    {driverInfo.isInactive && (
                                                        <span className="tv-driver-inactive-badge" title="Driver account is inactive" style={{ fontSize: 10, padding: '1px 5px' }}>
                                                            [Inactive]
                                                        </span>
                                                    )}
                                                </span>
                                            );
                                        })()}
                                    </td>

                                    <td>
                                        {getStatusPill(item.dmsStatus, item.syncStatus)}
                                    </td>

                                    <td>
                                        {item.dmsLatitude && item.dmsLongitude ? (
                                            <a
                                                href={`https://www.google.com/maps?q=${item.dmsLatitude},${item.dmsLongitude}`}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="dms-gps-link"
                                                onClick={e => e.stopPropagation()}
                                                title="View live GPS location in Maps"
                                            >
                                                <Navigation size={11} />
                                                <span>{item.dmsLatitude.toFixed(3)}, {item.dmsLongitude.toFixed(3)}</span>
                                                <ExternalLink size={10} style={{ opacity: 0.7 }} />
                                            </a>
                                        ) : (
                                            <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>No GPS ping</span>
                                        )}
                                    </td>

                                    <td>
                                        <span className="dms-time-cell">
                                            {item.dmsLastSyncedAt ? new Date(item.dmsLastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—'}
                                        </span>
                                    </td>

                                    <td style={{ textAlign: 'right' }}>
                                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                            <button
                                                type="button"
                                                className="dms-table-btn dms-table-track-btn"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    setSelectedDelivery(item);
                                                }}
                                                title="View Live Delivery Tracker"
                                            >
                                                <Truck size={12} />
                                                <span>Track</span>
                                            </button>
                                            {hasValidTask ? (
                                                <a
                                                    href={`/OpAdmin_Dashboard?taskId=${item.taskId}`}
                                                    className="dms-table-btn"
                                                    data-testid={`dms-tab-details-btn-${item.taskId}`}
                                                    onClick={(e) => {
                                                        if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.button === 0) {
                                                            e.preventDefault();
                                                            e.stopPropagation();
                                                            onViewTask(item.taskId);
                                                        }
                                                    }}
                                                    title="Open Task Details"
                                                    style={{ textDecoration: 'none' }}
                                                >
                                                    <span>Details</span>
                                                    <ChevronRight size={12} />
                                                </a>
                                            ) : (
                                                <button
                                                    type="button"
                                                    className="dms-table-btn"
                                                    data-testid={`dms-tab-details-btn-${item.dmsWaybillNo || item.dmsOrderId || idx}`}
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        setSelectedDelivery(item);
                                                    }}
                                                    title="View Pre-Delivery Details"
                                                >
                                                    <span>View</span>
                                                    <ChevronRight size={12} />
                                                </button>
                                            )}
                                        </div>
                                    </td>
                                </tr>
                                );
                            })}
                        </tbody>
                    </table>
                    {filteredDeliveries.length > 0 && (
                        <div className="dms-pagination-bar">
                            <span className="dms-pagination-info">
                                Showing {filteredDeliveries.length === 0 ? 0 : (currentPage - 1) * pageSize + 1}–{Math.min(currentPage * pageSize, filteredDeliveries.length)} of {filteredDeliveries.length} shipments
                            </span>
                            <Pagination
                                currentPage={currentPage}
                                totalPages={totalPages}
                                onPageChange={setCurrentPage}
                            />
                        </div>
                    )}
                    </>
                )}
            </div>
        </div>
    );
};

export default DmsDeliveryTab;
