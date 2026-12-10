import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
    Receipt,
    RefreshCw,
    AlertCircle,
    CheckCircle2,
    AlertTriangle,
    Layers,
    FileSpreadsheet,
    Zap,
    ChevronRight,
    Clock,
    CheckSquare,
    X,
    Loader2,
    PlusCircle,
    Users,
    Lightbulb,
} from 'lucide-react';
import { LiquidationTaskItem, LiquidationCorrectionsViewProps, isLiquidationTaskCompleted } from './types';
import LiquidationTasksList from './LiquidationTasksList';
import SubmitCorrectionModal from './SubmitCorrectionModal';
import TaskDetailModal from '../TaskDetailModal/TaskDetailModal';
import FormModal from '../FormModal/FormModal';
import api from '../../api';
import { aiService, SuitabilityResponseDTO } from '../../services/aiService';
import { suitabilityCache, reRankSuitabilityItems } from '../../services/suitabilityCache';
import { useToast } from '../Toast/Toast';
import StatusCard from '../StatusCard/StatusCard';
import './LiquidationCorrections.css';
import '../PreDeliveryTab/PreDeliveryTab.css';

export const LiquidationCorrectionsView: React.FC<LiquidationCorrectionsViewProps> = ({
    showHeader = true,
    initialRequestId,
    userRole = 'Coordinator',
    currentUserId,
    onOpenTask: propOnOpenTask,
    onTaskCreated,
    onNavigateToCreateTask,
}) => {
    const { success: toastSuccess, error: toastError } = useToast();

    const [tasks, setTasks] = useState<LiquidationTaskItem[]>([]);
    const [loading, setLoading] = useState<boolean>(true);
    const [refreshing, setRefreshing] = useState<boolean>(false);
    const [error, setError] = useState<string | null>(null);

    // Selected task for task detail modal
    const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
    const [isDetailModalOpen, setIsDetailModalOpen] = useState<boolean>(false);

    // Selected task for submitting correction modal
    const [selectedTaskForCorrection, setSelectedTaskForCorrection] = useState<LiquidationTaskItem | null>(null);
    const [isCorrectionModalOpen, setIsCorrectionModalOpen] = useState<boolean>(false);

    // Sub-tab segregation: Awaiting STARS Task vs Active Tasks
    const [activeSubTab, setActiveSubTab] = useState<'pending' | 'active'>('pending');
    const [hasManualTabSwitch, setHasManualTabSwitch] = useState<boolean>(false);
    const [createdItemIds, setCreatedItemIds] = useState<Set<string>>(new Set());

    // Create STARS Task modal state
    const [taskModalItem, setTaskModalItem] = useState<LiquidationTaskItem | null>(null);
    const [detailModalItem, setDetailModalItem] = useState<LiquidationTaskItem | null>(null);
    const [assignableUsers, setAssignableUsers] = useState<{
        id: string;
        fullName: string;
        role: string;
        employeeNumber?: string;
        workload?: number;
        isAvailable?: boolean;
        availabilityStatus?: string;
    }[]>([]);
    const [loadingUsers, setLoadingUsers] = useState<boolean>(false);
    const [selectedAssigneeId, setSelectedAssigneeId] = useState<string>('');
    const [assigneeSearch, setAssigneeSearch] = useState<string>('');
    const [isEvaluatingSuitability, setIsEvaluatingSuitability] = useState<boolean>(false);
    const [suitabilityRanks, setSuitabilityRanks] = useState<Record<string, { rank?: number; rationale?: string; score: number }>>({});
    const [recommendation, setRecommendation] = useState<{ accountId: string; employeeName: string; reason: string; employeeNumber?: string; rank?: number } | null>(null);
    const [taskTitle, setTaskTitle] = useState<string>('');
    const [taskDescription, setTaskDescription] = useState<string>('');
    const [taskPriority, setTaskPriority] = useState<'Urgent' | 'High' | 'Medium' | 'Low'>('High');
    const [taskDeadline, setTaskDeadline] = useState<string>('');
    const [creatingTask, setCreatingTask] = useState<boolean>(false);

    // Fetch liquidation correction tasks
    const fetchTasks = useCallback(async (isSilent = false) => {
        if (!isSilent) setLoading(true);
        else setRefreshing(true);
        setError(null);

        try {
            // 1. First attempt primary endpoint
            let fetchedList: LiquidationTaskItem[] = [];
            try {
                const res = await api.get('/api/foms-integration/liquidation-tasks');
                const data = res.data;
                if (data && data.isSuccess && Array.isArray(data.data)) {
                    fetchedList = data.data;
                } else if (Array.isArray(data)) {
                    fetchedList = data;
                }
            } catch (primaryErr: any) {
                // If 404 or not implemented on this host, gracefully fallback to general task query
                console.warn('[LiquidationCorrectionsView] Primary query endpoint returned error, checking /api/Task fallback...', primaryErr?.message);
                try {
                    const fallbackRes = await api.get('/api/Task');
                    const taskList = fallbackRes.data?.data?.items || fallbackRes.data?.data || fallbackRes.data || [];
                    if (Array.isArray(taskList)) {
                        const liqTasks = taskList.filter((t: any) =>
                            (t.title || '').includes('[Liquidation Correction]') ||
                            (t.title || '').toLowerCase().includes('liquidation correction') ||
                            (t.description || '').toLowerCase().includes('automated liquidation correction routed from foms')
                        );

                        // Parse fields directly from task title and description (no N+1 per-task fan-out)
                        const enriched = liqTasks.map((t: any) => {
                            const desc = t.description || '';
                            const reqMatch = desc.match(/Request ID:\s*([^\n]+)/i);
                            const courierMatch = desc.match(/Requester:\s*([^\n]+)/i);
                            const reasonMatch = desc.match(/Correction Reason:\s*([^\n]+)/i);
                            const amountMatch = desc.match(/Amount:\s*₱?([^\n]+)/i);
                            const refMatch = desc.match(/Delivery\/Trip Reference:\s*([^\n]+)/i);
                            const statusMatch = desc.match(/Status:\s*([^\n]+)/i);

                            return {
                                id: `liq-${t.id}`,
                                taskId: t.id,
                                taskNumber: t.taskNumber || 'TASK',
                                requestId: reqMatch ? reqMatch[1].trim() : (t.title.match(/\[Liquidation Correction\]\s*([^\s-]+)/i)?.[1] || 'LIQ-TASK'),
                                requester: courierMatch ? courierMatch[1].trim() : 'Assigned Personnel',
                                deliveryReference: refMatch ? refMatch[1].trim() : null,
                                liquidationStatus: statusMatch ? statusMatch[1].trim() : 'For Correction',
                                correctionReason: reasonMatch ? reasonMatch[1].trim() : 'Receipt discrepancy noted by Finance',
                                dueDate: t.deadline,
                                amount: amountMatch ? parseFloat(amountMatch[1].replace(/,/g, '')) : null,
                                correctionStatus: t.status === 3 ? 'Completed' : t.status === 2 ? 'Corrected' : 'InProgress',
                                fomsSyncStatus: 'Pending',
                                taskStatus: t.status === 3 ? 'Completed' : t.status === 2 ? 'DonePendingReview' : 'InProgress',
                                priorityLevel: t.priorityLevel === 3 ? 'Urgent' : t.priorityLevel === 2 ? 'High' : t.priorityLevel === 1 ? 'Medium' : 'Low',
                                createdAt: t.createdAt,
                                updatedAt: t.updatedAt,
                            } as LiquidationTaskItem;
                        });
                        fetchedList = enriched;
                    }
                } catch (fallbackErr) {
                    console.error('[LiquidationCorrectionsView] Fallback task query error:', fallbackErr);
                }
            }

            setTasks(fetchedList);
        } catch (err: any) {
            setError(err?.response?.data?.message || err?.message || 'Failed to fetch liquidation correction tasks.');
        } finally {
            setLoading(false);
            setRefreshing(false);
        }
    }, []);

    useEffect(() => {
        fetchTasks();
    }, [fetchTasks]);

    const effectiveTasks = tasks;

    // Determine whether a liquidation record has already been created as an active STARS operational task
    const isItemCreatedAsTask = useCallback((item: LiquidationTaskItem): boolean => {
        try {
            const raw = localStorage.getItem('stars_created_liquidations');
            if (raw) {
                const arr = JSON.parse(raw);
                if (Array.isArray(arr)) {
                    if (arr.includes(item.id) || (item.taskId && arr.includes(item.taskId)) || arr.includes(item.requestId)) {
                        return true;
                    }
                }
            }
        } catch { }

        if (createdItemIds.has(item.id) || (item.taskId && createdItemIds.has(item.taskId)) || createdItemIds.has(item.requestId)) {
            return true;
        }

        if (item.correctedReceiptsUrl) return true;
        const cs = (item.correctionStatus || '').toLowerCase();
        if (cs === 'corrected' || cs === 'completed' || cs === 'inprogress') return true;

        const ts = (item.taskStatus || '').toLowerCase();
        if (
            ts === 'completed' ||
            ts === 'done' ||
            ts === 'in progress' ||
            ts === 'inprogress' ||
            ts === 'in review' ||
            ts === 'donependingreview' ||
            ts === 'done/pending review' ||
            ts === 'pendingreview'
        ) {
            return true;
        }

        return false;
    }, [createdItemIds]);

    const pendingLiquidations = useMemo(
        () => effectiveTasks.filter(item => !isItemCreatedAsTask(item)),
        [effectiveTasks, isItemCreatedAsTask]
    );

    const activeLiquidations = useMemo(
        () => effectiveTasks.filter(item => isItemCreatedAsTask(item)),
        [effectiveTasks, isItemCreatedAsTask]
    );

    // Defect 93: the Active Tasks badge counts only open (non-completed) correction tasks.
    const openLiquidationCount = useMemo(
        () => activeLiquidations.filter(item => !isLiquidationTaskCompleted(item)).length,
        [activeLiquidations]
    );

    useEffect(() => {
        if (!hasManualTabSwitch && !loading) {
            if (pendingLiquidations.length > 0) {
                setActiveSubTab('pending');
            } else if (activeLiquidations.length > 0) {
                setActiveSubTab('active');
            }
        }
    }, [pendingLiquidations.length, activeLiquidations.length, loading, hasManualTabSwitch]);

    const extractLiquidationDetails = useCallback((item: LiquidationTaskItem) => {
        const desc = item.description || '';
        const parseMoney = (regex: RegExp): number | null => {
            const m = desc.match(regex);
            if (!m) return null;
            const n = parseFloat(m[1].replace(/,/g, '').trim());
            return isNaN(n) ? null : n;
        };
        const formatMoney = (val: number | null | undefined, fallback = '₱0.00') =>
            val != null ? `₱${Number(val).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : fallback;

        const voucherMatch = desc.match(/Voucher\s*\/\s*Trip Reference:\s*([^\n]+)/i) || desc.match(/Delivery\/Trip Reference:\s*([^\n]+)/i);
        const purposeMatch = desc.match(/Expense Summary:\s*([^\n]+)/i); // matches both "Expense Summary:" and legacy "Purpose / Expense Summary:"
        const purposeOnlyMatch = desc.match(/(?:^|\n)Purpose:\s*([^\n]+)/i); // distinct "Purpose:" line (not the legacy combined label)
        const notesMatch = desc.match(/(?:Supporting Notes\s*\/\s*Receipt Remarks|Remarks):\s*([^\n]+)/i);

        const voucherReference = item.voucherReference || (voucherMatch ? voucherMatch[1].trim() : null) || item.deliveryReference || item.requestId;
        const totalLiquidatedAmount = item.amount != null ? item.amount : parseMoney(/(?:Total Liquidated Amount|Amount):\s*₱?([^\n]+)/i);
        const leftoverCashReturned = item.leftoverCashReturned != null ? item.leftoverCashReturned : parseMoney(/Leftover Cash Returned:\s*₱?([^\n]+)/i);
        const reimbursementDue = item.reimbursementDue != null ? item.reimbursementDue : parseMoney(/Reimbursement Due:\s*₱?([^\n]+)/i);
        const expenseSummary = item.expenseSummary || (purposeMatch ? purposeMatch[1].trim() : null) || '';
        const purpose = item.purpose || (purposeOnlyMatch ? purposeOnlyMatch[1].trim() : null) || '';
        const supportingNotes = item.supportingNotes || (notesMatch ? notesMatch[1].trim() : null) || item.resolutionRemarks || '';

        return {
            voucherReference,
            totalLiquidatedAmount,
            totalLiquidatedFormatted: formatMoney(totalLiquidatedAmount, '—'),
            leftoverCashReturned,
            leftoverCashFormatted: formatMoney(leftoverCashReturned, '₱0.00'),
            reimbursementDue,
            reimbursementDueFormatted: formatMoney(reimbursementDue, '₱0.00'),
            purpose,
            expenseSummary,
            supportingNotes,
        };
    }, []);

    const handleOpenCreateTaskModal = async (item: LiquidationTaskItem) => {
        if (onNavigateToCreateTask) {
            onNavigateToCreateTask({ source: 'foms_liquidation', item });
            return;
        }
        const meta = extractLiquidationDetails(item);
        setTaskModalItem(item);
        setTaskTitle(`[Liquidation Correction] ${item.requestId} - ${item.requester}`);
        setTaskDescription(
            `Automated liquidation correction routed from FOMS.\n` +
            `Request ID: ${item.requestId}\n` +
            `Voucher / Trip Reference: ${meta.voucherReference}\n` +
            (item.liquidationId ? `Liquidation ID: ${item.liquidationId}\n` : '') +
            `Requester: ${item.requester}${item.requesterEmployeeId ? ` (${item.requesterEmployeeId})` : ''}\n` +
            (item.deliveryReference ? `Delivery/Trip Reference: ${item.deliveryReference}\n` : '') +
            `Status: ${item.liquidationStatus}\n` +
            `Correction Reason: ${item.correctionReason}\n` +
            `Total Liquidated Amount: ${meta.totalLiquidatedFormatted}\n` +
            `Leftover Cash Returned: ${meta.leftoverCashFormatted}\n` +
            `Reimbursement Due: ${meta.reimbursementDueFormatted}\n` +
            (meta.purpose ? `Purpose: ${meta.purpose}\n` : '') +
            (meta.expenseSummary ? `Expense Summary: ${meta.expenseSummary}\n` : '') +
            `Due Date: ${item.dueDate ? item.dueDate.substring(0, 10) : 'N/A'}\n` +
            (meta.supportingNotes ? `Supporting Notes / Receipt Remarks: ${meta.supportingNotes}` : '')
        );
        const isUrgent = (item.liquidationStatus || '').toLowerCase().includes('reject') || item.priorityLevel === 'Urgent';
        const normalizedPriority = isUrgent
            ? 'Urgent'
            : (['High', 'Medium', 'Low'].includes(item.priorityLevel || '') ? (item.priorityLevel as 'High' | 'Medium' | 'Low') : 'High');
        setTaskPriority(normalizedPriority);
        const defaultDue = item.dueDate
            ? item.dueDate.substring(0, 10)
            : new Date(Date.now() + 2 * 86400000).toISOString().substring(0, 10);
        setTaskDeadline(defaultDue);
        setSelectedAssigneeId('');
        setAssigneeSearch('');
        setSuitabilityRanks({});
        setRecommendation(null);

        setLoadingUsers(true);
        try {
            const res = await api.get('/api/Task/assignable-users?pageNumber=1&pageSize=100');
            const rawList = res.data?.data?.items || res.data?.data || res.data?.items || (Array.isArray(res.data) ? res.data : []);
            const activeStaff = (Array.isArray(rawList) ? rawList : [])
                .filter((u: any) => u.isActive !== false && u.isDeactivated !== true && (u.employmentStatus === 'Active' || !u.employmentStatus))
                .map((u: any) => ({
                    id: String(u.userId || u.id || ''),
                    fullName: u.fullName || `${u.firstName || ''} ${u.lastName || ''}`.trim() || u.email || 'Unknown Employee',
                    role: u.roleName || u.role || 'Staff',
                    employeeNumber: u.employeeNumber,
                    workload: typeof u.activeTaskCount === 'number' ? u.activeTaskCount : (typeof u.workload === 'number' ? u.workload : undefined),
                    isAvailable: u.isAvailable !== false && u.availabilityStatus !== 'Offline' && u.availabilityStatus !== 'On Leave',
                    availabilityStatus: u.availabilityStatus || (u.isAvailable === false ? 'Unavailable' : 'Available'),
                }))
                .filter((u: any) => u.id.length > 0);
            setAssignableUsers(activeStaff);
            const defaultCoord = activeStaff.find(u =>
                u.role.toLowerCase().includes('coordinator') || u.role.toLowerCase().includes('accountant')
            );
            if (defaultCoord) setSelectedAssigneeId(defaultCoord.id);
        } catch {
            setAssignableUsers([]);
            toastError('Failed to load assignable STARS employees.');
        } finally {
            setLoadingUsers(false);
        }
    };

    const handleEvaluateSuitability = useCallback(async () => {
        if (isEvaluatingSuitability) return;
        const taskId = taskModalItem?.taskId || undefined;
        const cacheKey = suitabilityCache.generateKey({
            taskId,
            classification: 1,
        });

        const cached = suitabilityCache.get(cacheKey);
        if (cached && cached.items.length > 0) {
            const top = cached.items[0];
            const ranks: Record<string, { rank?: number; rationale?: string; score: number }> = {};
            cached.items.forEach(item => {
                ranks[item.employeeId] = { rank: item.rank, rationale: item.rationale, score: item.suitabilityScore };
            });
            setSuitabilityRanks(ranks);
            setRecommendation({
                accountId: top.employeeId,
                employeeName: top.fullName,
                reason: top.rationale || `Suitability Score: ${top.suitabilityScore.toFixed(2)} (Cached)`,
                employeeNumber: top.employeeNumber || '',
                rank: top.rank ?? 1,
            });
            return;
        }

        setIsEvaluatingSuitability(true);
        try {
            let items: SuitabilityResponseDTO[] = [];
            if (taskId) {
                const res = await aiService.getSuitability(taskId, 1, 10);
                if (res.data?.isSuccess && res.data?.data?.items) {
                    items = res.data.data.items;
                }
            }
            if (items.length === 0) {
                const res = await aiService.getSuitabilityPreview(undefined, 1, 1, 20);
                if (res.data?.isSuccess && res.data?.data?.items) {
                    items = res.data.data.items;
                }
            }
            if (items.length > 0) {
                const rankedItems = reRankSuitabilityItems(items);
                suitabilityCache.set(cacheKey, rankedItems);
                const ranks: Record<string, { rank?: number; rationale?: string; score: number }> = {};
                rankedItems.forEach(item => {
                    ranks[item.employeeId] = { rank: item.rank, rationale: item.rationale, score: item.suitabilityScore };
                });
                setSuitabilityRanks(ranks);
                const top = rankedItems[0];
                setRecommendation({
                    accountId: top.employeeId,
                    employeeName: top.fullName,
                    reason: top.rationale || `Suitability Score: ${top.suitabilityScore.toFixed(2)}`,
                    employeeNumber: top.employeeNumber || '',
                    rank: top.rank ?? 1,
                });
            }
        } catch (err) {
            console.error('Failed to evaluate suitability in LiquidationCorrectionsView:', err);
        } finally {
            setIsEvaluatingSuitability(false);
        }
    }, [isEvaluatingSuitability, taskModalItem?.taskId]);

    const topRecommendedId = useMemo(() => {
        const hasAiRanks = Object.keys(suitabilityRanks).length > 0;
        if (hasAiRanks) {
            let topId: string | null = null;
            let lowestRank = Infinity;
            let highestScore = -Infinity;
            for (const u of assignableUsers) {
                const info = suitabilityRanks[u.id];
                if (!info) continue;
                const r = info.rank ?? Infinity;
                if (r < lowestRank || (r === lowestRank && (info.score ?? -Infinity) > highestScore)) {
                    lowestRank = r;
                    highestScore = info.score ?? -Infinity;
                    topId = u.id;
                }
            }
            if (topId) return topId;
        }
        return recommendation?.accountId ?? null;
    }, [suitabilityRanks, assignableUsers, recommendation?.accountId]);

    const filteredAssignableUsers = useMemo(() => {
        let list = assignableUsers;
        if (assigneeSearch.trim()) {
            const q = assigneeSearch.toLowerCase();
            list = list.filter(u =>
                u.fullName.toLowerCase().includes(q) ||
                (u.role && u.role.toLowerCase().includes(q)) ||
                (u.employeeNumber && u.employeeNumber.toLowerCase().includes(q))
            );
        }
        if (Object.keys(suitabilityRanks).length > 0 || topRecommendedId) {
            list = [...list].sort((a, b) => {
                if (topRecommendedId) {
                    if (a.id === topRecommendedId && b.id !== topRecommendedId) return -1;
                    if (b.id === topRecommendedId && a.id !== topRecommendedId) return 1;
                }
                const aiA = suitabilityRanks[a.id];
                const aiB = suitabilityRanks[b.id];
                if (!aiA && !aiB) return 0;
                if (!aiA) return 1;
                if (!aiB) return -1;
                if (aiA.rank !== undefined && aiB.rank !== undefined && aiA.rank !== aiB.rank) {
                    return aiA.rank - aiB.rank;
                }
                return (aiB.score ?? 0) - (aiA.score ?? 0);
            });
        }
        return list;
    }, [assignableUsers, assigneeSearch, suitabilityRanks, topRecommendedId]);

    const handleSubmitCreateTask = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!taskModalItem) return;
        if (!selectedAssigneeId) {
            toastError('Please select an active STARS employee to assign this task.');
            return;
        }

        setCreatingTask(true);
        try {
            const priorityLevel = taskPriority === 'Urgent' ? 3 : taskPriority === 'High' ? 2 : taskPriority === 'Medium' ? 1 : 0;
            const deadlineIso = taskDeadline
                ? new Date(`${taskDeadline}T23:59:59.000Z`).toISOString()
                : (taskModalItem.dueDate || new Date(Date.now() + 2 * 86400000).toISOString());

            const taskPayload = {
                title: taskTitle.trim() || `[Liquidation Correction] ${taskModalItem.requestId} - ${taskModalItem.requester}`,
                description: taskDescription,
                category: 'Financial Operations',
                classification: 1,
                assignmentScope: 0,
                priority: taskPriority,
                priorityLevel,
                deadline: deadlineIso,
                assignedUserIds: [selectedAssigneeId],
            };

            const createRes = await api.post('/api/Task', taskPayload);
            const data = createRes.data?.data || createRes.data;
            const createdTaskId = data?.id || data?.taskId || data?.Id || taskModalItem.taskId;

            if (createdTaskId) {
                await api.post('/api/foms-integration/tasks/link-liquidation', {
                    taskId: createdTaskId,
                    requestId: taskModalItem.requestId,
                    requester: taskModalItem.requester,
                    requesterEmployeeId: taskModalItem.requesterEmployeeId,
                    deliveryReference: taskModalItem.deliveryReference,
                    liquidationStatus: taskModalItem.liquidationStatus,
                    correctionReason: taskModalItem.correctionReason,
                    amount: taskModalItem.amount,
                }).catch(() => { });
            }

            try {
                const raw = localStorage.getItem('stars_created_liquidations');
                const arr = raw ? JSON.parse(raw) : [];
                const set = new Set(Array.isArray(arr) ? arr : []);
                set.add(taskModalItem.id);
                if (taskModalItem.taskId) set.add(taskModalItem.taskId);
                if (createdTaskId) set.add(createdTaskId);
                if (taskModalItem.requestId) set.add(taskModalItem.requestId);
                localStorage.setItem('stars_created_liquidations', JSON.stringify(Array.from(set)));
            } catch { }

            setCreatedItemIds(prev => {
                const next = new Set(prev);
                next.add(taskModalItem.id);
                if (taskModalItem.taskId) next.add(taskModalItem.taskId);
                if (createdTaskId) next.add(createdTaskId);
                if (taskModalItem.requestId) next.add(taskModalItem.requestId);
                return next;
            });

            const assignedEmp = assignableUsers.find(u => u.id === selectedAssigneeId);
            toastSuccess(`Operational task created for ${taskModalItem.requestId} and assigned to ${assignedEmp?.fullName || 'selected employee'}.`);
            setTaskModalItem(null);
            setHasManualTabSwitch(true);
            setActiveSubTab('pending');
            if (onTaskCreated) onTaskCreated();
            await fetchTasks(true);
        } catch (err: any) {
            toastError(err?.response?.data?.message || err?.message || 'Failed to create STARS task for liquidation correction.');
        } finally {
            setCreatingTask(false);
        }
    };

    // KPI Metrics calculation
    const metrics = useMemo(() => {
        const total = effectiveTasks.length;
        let forCorrection = 0;
        let rejected = 0;
        let syncSuccess = 0;
        let syncFailed = 0;

        effectiveTasks.forEach(t => {
            const status = (t.liquidationStatus || '').toLowerCase();
            if (status.includes('reject')) rejected++;
            else forCorrection++;

            const sync = (t.fomsSyncStatus || '').toLowerCase();
            if (sync === 'callbacksuccess') syncSuccess++;
            else if (sync === 'failed') syncFailed++;
        });

        return { total, forCorrection, rejected, syncSuccess, syncFailed };
    }, [effectiveTasks]);

    // Task Selection Handler
    const handleOpenTask = (taskId: string) => {
        if (propOnOpenTask) {
            propOnOpenTask(taskId);
        } else {
            setSelectedTaskId(taskId);
            setIsDetailModalOpen(true);
        }
    };

    // Open attach receipts modal
    const handleAttachReceipts = (task: LiquidationTaskItem) => {
        setSelectedTaskForCorrection(task);
        setIsCorrectionModalOpen(true);
    };

    return (
        <div className="liquidation-view-container" data-testid="liquidation-corrections-view">
            {showHeader && (
                <div className="liquidation-header">
                    <div className="liquidation-header-left">
                        <div className="liquidation-title">
                            <Receipt size={22} color="#2563eb" />
                            <span>Expense Liquidation Corrections (FOMS Integration)</span>
                        </div>
                        <div className="liquidation-subtitle">
                            Automated operational remediation workflow for late, rejected, or incomplete courier expense liquidations.
                        </div>
                    </div>
                    <div className="liquidation-header-actions">
                        <button
                            type="button"
                            className="liq-btn liq-btn-outline"
                            onClick={() => fetchTasks(true)}
                            disabled={refreshing || loading}
                            data-testid="header-sync-btn"
                        >
                            <RefreshCw size={13} className={refreshing ? 'spin' : ''} />
                            <span>{refreshing ? 'Refreshing...' : 'Sync with FOMS'}</span>
                        </button>
                    </div>
                </div>
            )}

            {/* ── Top Hero Banner & 4-Stage Liquidation Correction Lifecycle ── */}
            <div className="foms-graph-hero" style={{ marginBottom: 20 }}>
                <div className="foms-graph-hero-top">
                    <div className="foms-graph-hero-content">
                        <h2 className="foms-graph-hero-title">
                            Expense Liquidation Corrections &amp; Revalidation
                        </h2>
                        <p className="foms-graph-hero-desc">
                            STARS receives rejected or incomplete expense liquidation requests from FOMS, assigns operational correction tasks
                            to Coordinators, and transmits updated receipts back to FOMS for automated revalidation.
                        </p>
                    </div>
                </div>

                <div className="foms-graph-pipeline">
                    <div className="foms-pipeline-step done">
                        <div className="foms-pipeline-dot">1</div>
                        <div className="foms-pipeline-text">
                            <span className="foms-step-title">FOMS Correction Alert</span>
                            <span className="foms-step-sub">Inbound M2M Webhook</span>
                        </div>
                    </div>
                    <ChevronRight size={16} className="foms-pipeline-arrow" />
                    <div className="foms-pipeline-step done">
                        <div className="foms-pipeline-dot">2</div>
                        <div className="foms-pipeline-text">
                            <span className="foms-step-title">STARS Task Assigned</span>
                            <span className="foms-step-sub">Coordinator Follow-up</span>
                        </div>
                    </div>
                    <ChevronRight size={16} className="foms-pipeline-arrow" />
                    <div className="foms-pipeline-step done">
                        <div className="foms-pipeline-dot">3</div>
                        <div className="foms-pipeline-text">
                            <span className="foms-step-title">Submit Corrected Proof</span>
                            <span className="foms-step-sub">Upload Receipts &amp; Notes</span>
                        </div>
                    </div>
                    <ChevronRight size={16} className="foms-pipeline-arrow" />
                    <div className="foms-pipeline-step active">
                        <div className="foms-pipeline-dot">4</div>
                        <div className="foms-pipeline-text">
                            <span className="foms-step-title">FOMS Revalidation</span>
                            <span className="foms-step-sub">Callback Acknowledged</span>
                        </div>
                    </div>
                </div>
            </div>

            {/* KPI Summary Cards Grid */}
            <div className="stats-row" style={{ padding: 0, marginBottom: 20 }}>
                <StatusCard
                    icon={<Layers size={20} strokeWidth={2.3} />}
                    variant="teal"
                    label="TOTAL CORRECTIONS"
                    value={metrics.total}
                    subtext="M2M Tasks Ingested"
                />
                <StatusCard
                    icon={<AlertTriangle size={20} strokeWidth={2.3} />}
                    variant="warning"
                    label="FOR CORRECTION"
                    value={metrics.forCorrection}
                    subtext="Missing/Invalid Proofs"
                />
                <StatusCard
                    icon={<AlertCircle size={20} strokeWidth={2.3} />}
                    variant="danger"
                    label="REJECTED / OVERDUE"
                    value={metrics.rejected}
                    subtext="Urgent Priority Flag"
                />
                <StatusCard
                    icon={<CheckCircle2 size={20} strokeWidth={2.3} />}
                    variant="success"
                    label="FOMS REVALIDATION"
                    value={metrics.syncSuccess}
                    subtext="Callback Acknowledged"
                />
            </div>

            {/* Error Banner */}
            {error && effectiveTasks.length === 0 && (
                <div className="task-detail-modal-error" style={{ marginBottom: '1rem' }}>
                    <AlertCircle size={18} color="#dc2626" />
                    <span>{error}</span>
                </div>
            )}

            {/* Sub-Tabs: Awaiting STARS Task vs Active Tasks (matching Invoice Endorsement) */}
            <div className="pre-delivery-nav-tabs" style={{ marginBottom: 16 }}>
                <button
                    type="button"
                    className={`pre-delivery-tab-btn ${activeSubTab === 'pending' ? 'active' : ''}`}
                    onClick={() => { setHasManualTabSwitch(true); setActiveSubTab('pending'); }}
                    data-testid="liquidation-awaiting-tab"
                >
                    <Clock size={16} />
                    Awaiting STARS Task
                    <span className="pre-delivery-tab-count">{pendingLiquidations.length}</span>
                </button>
                <button
                    type="button"
                    className={`pre-delivery-tab-btn ${activeSubTab === 'active' ? 'active' : ''}`}
                    onClick={() => { setHasManualTabSwitch(true); setActiveSubTab('active'); }}
                    data-testid="liquidation-active-tab"
                >
                    <CheckSquare size={16} />
                    Active Tasks
                    <span className="pre-delivery-tab-count" data-testid="liquidation-active-tab-count">{openLiquidationCount}</span>
                </button>
            </div>

            {/* Tasks List */}
            <LiquidationTasksList
                tasks={activeSubTab === 'pending' ? pendingLiquidations : activeLiquidations}
                loading={loading}
                onRefresh={() => fetchTasks(true)}
                onOpenTask={handleOpenTask}
                userRole={userRole}
                currentUserId={currentUserId}
                onAttachReceipts={handleAttachReceipts}
                onCreateTask={handleOpenCreateTaskModal}
                onViewRecordDetails={(item) => setDetailModalItem(item)}
                isAwaitingTask={activeSubTab === 'pending'}
            />

            {/* Liquidation Record Details Modal (Before Task Creation) */}
            {detailModalItem && (() => {
                const meta = extractLiquidationDetails(detailModalItem);
                return (
                    <div className="liq-modal-overlay" onClick={() => setDetailModalItem(null)} data-testid="liquidation-record-details-modal">
                        <div className="liq-modal-dialog" onClick={e => e.stopPropagation()} style={{ maxWidth: 560 }}>
                            <div className="liq-modal-header">
                                <div className="liq-modal-title">
                                    <Receipt size={18} color="#2563eb" />
                                    <span>Liquidation Correction Details — {detailModalItem.requestId}</span>
                                </div>
                                <button
                                    type="button"
                                    className="liq-modal-close"
                                    onClick={() => setDetailModalItem(null)}
                                    aria-label="Close"
                                >
                                    <X size={16} />
                                </button>
                            </div>
                            <div style={{ padding: '1rem 1.25rem', display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem', background: '#f8fafc', padding: '0.85rem', borderRadius: 8, border: '1px solid #e2e8f0', fontSize: '0.82rem' }}>
                                    <div>
                                        <div style={{ color: '#64748b', fontSize: '0.72rem', fontWeight: 600, textTransform: 'uppercase' }}>Voucher / Trip Reference</div>
                                        <div style={{ fontWeight: 600, color: '#0f172a', marginTop: 2 }}>{meta.voucherReference}</div>
                                    </div>
                                    <div>
                                        <div style={{ color: '#64748b', fontSize: '0.72rem', fontWeight: 600, textTransform: 'uppercase' }}>Total Liquidated Amount</div>
                                        <div style={{ fontWeight: 700, color: '#0f172a', marginTop: 2 }}>{meta.totalLiquidatedFormatted}</div>
                                    </div>
                                    <div>
                                        <div style={{ color: '#64748b', fontSize: '0.72rem', fontWeight: 600, textTransform: 'uppercase' }}>Leftover Cash Returned</div>
                                        <div style={{ fontWeight: 600, color: '#0f172a', marginTop: 2 }}>{meta.leftoverCashFormatted}</div>
                                    </div>
                                    <div>
                                        <div style={{ color: '#64748b', fontSize: '0.72rem', fontWeight: 600, textTransform: 'uppercase' }}>Reimbursement Due</div>
                                        <div style={{ fontWeight: 600, color: '#0f172a', marginTop: 2 }}>{meta.reimbursementDueFormatted}</div>
                                    </div>
                                    <div style={{ gridColumn: '1 / -1' }}>
                                        <div style={{ color: '#64748b', fontSize: '0.72rem', fontWeight: 600, textTransform: 'uppercase' }}>Purpose</div>
                                        <div style={{ color: '#0f172a', marginTop: 2 }}>{meta.purpose || '—'}</div>
                                    </div>
                                    <div style={{ gridColumn: '1 / -1' }}>
                                        <div style={{ color: '#64748b', fontSize: '0.72rem', fontWeight: 600, textTransform: 'uppercase' }}>Expense Summary</div>
                                        <div style={{ color: '#0f172a', marginTop: 2 }}>{meta.expenseSummary || '—'}</div>
                                    </div>
                                    <div style={{ gridColumn: '1 / -1' }}>
                                        <div style={{ color: '#64748b', fontSize: '0.72rem', fontWeight: 600, textTransform: 'uppercase' }}>Supporting Notes / Receipt Remarks</div>
                                        <div style={{ color: '#334155', marginTop: 2 }}>{meta.supportingNotes}</div>
                                    </div>
                                </div>

                                <div style={{ fontSize: '0.8rem', color: '#475569', display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                                    <span><strong>Requester:</strong> {detailModalItem.requester}</span>
                                    <span><strong>Status:</strong> {detailModalItem.liquidationStatus}</span>
                                </div>

                                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '0.25rem' }}>
                                    <button
                                        type="button"
                                        className="liq-btn liq-btn-outline"
                                        onClick={() => setDetailModalItem(null)}
                                    >
                                        Close
                                    </button>
                                    <button
                                        type="button"
                                        className="liq-btn liq-btn-primary"
                                        style={{ background: 'var(--teal, #00A99D)', color: '#fff', borderColor: 'var(--teal, #00A99D)' }}
                                        onClick={() => {
                                            const item = detailModalItem;
                                            setDetailModalItem(null);
                                            handleOpenCreateTaskModal(item);
                                        }}
                                    >
                                        <PlusCircle size={13} />
                                        <span>Create Task</span>
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                );
            })()}

            {/* Create STARS Task Modal */}
            {taskModalItem && (
                <div data-testid="create-liquidation-task-modal">
                    <FormModal
                        isOpen={!!taskModalItem}
                        onClose={() => !creatingTask && setTaskModalItem(null)}
                        title={`Create STARS Liquidation Task — ${taskModalItem.requestId}`}
                        subtitle={`${taskModalItem.requester} • Configure task details and assign an active STARS employee`}
                        size="xl"
                        onSubmit={handleSubmitCreateTask}
                        footer={
                            <div className="fm-footer" style={{ marginTop: 0 }}>
                                <button
                                    type="button"
                                    className="fm-btn fm-btn-cancel"
                                    onClick={() => setTaskModalItem(null)}
                                    disabled={creatingTask}
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    className="fm-btn fm-btn-primary"
                                    disabled={creatingTask || !selectedAssigneeId}
                                    data-testid="confirm-create-liquidation-task-btn"
                                >
                                    {creatingTask ? 'Creating Task...' : 'Create & Assign Task'}
                                </button>
                            </div>
                        }
                    >
                        {(() => {
                            const meta = extractLiquidationDetails(taskModalItem);
                            return (
                                <div className="mgr-modal-hierarchy fm-two-col">
                                    <div className="fm-col">
                                        <div className="fm-section fm-section-card">
                                            <h5 className="fm-section-title">Task Information</h5>
                                            <div className="fm-field">
                                                <label className="fm-label">Task Title</label>
                                                <input
                                                    type="text"
                                                    className="fm-input"
                                                    value={taskTitle}
                                                    onChange={e => setTaskTitle(e.target.value)}
                                                    required
                                                />
                                            </div>
                                            <div className="fm-field" style={{ marginBottom: 0 }}>
                                                <label className="fm-label">Description</label>
                                                <textarea
                                                    className="fm-input"
                                                    rows={4}
                                                    value={taskDescription}
                                                    onChange={e => setTaskDescription(e.target.value)}
                                                    required
                                                />
                                            </div>
                                        </div>

                                        {/* ── FOMS Liquidation Details Card ── */}
                                        <div className="fm-section fm-section-card" style={{ border: '1.5px solid var(--primary, #0284c7)', background: 'rgba(2, 132, 199, 0.03)' }}>
                                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: 13, color: 'var(--text-primary)' }}>
                                                    <Receipt size={15} color="var(--primary, #0284c7)" />
                                                    <span>FOMS Liquidation Details</span>
                                                </div>
                                                <span style={{ fontSize: 10, background: 'rgba(2,132,199,0.1)', color: '#0284c7', padding: '2px 6px', borderRadius: 4, fontWeight: 600 }}>
                                                    From FOMS
                                                </span>
                                            </div>
                                            <p style={{ margin: '3px 0 0 23px', fontSize: 11, color: 'var(--text-secondary)' }}>
                                                Pre-filled liquidation breakdown and expense remarks synced from FOMS.
                                            </p>

                                            <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
                                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                                                    <div className="fm-field" style={{ margin: 0 }}>
                                                        <label className="fm-label" style={{ fontSize: 11 }}>Request ID</label>
                                                        <input className="fm-input" value={taskModalItem.requestId} readOnly style={{ fontSize: 12, background: '#f8fafc', fontWeight: 600 }} />
                                                    </div>
                                                    <div className="fm-field" style={{ margin: 0 }}>
                                                        <label className="fm-label" style={{ fontSize: 11 }}>Voucher / Trip Ref</label>
                                                        <input className="fm-input" value={meta.voucherReference} readOnly style={{ fontSize: 12, background: '#f8fafc' }} />
                                                    </div>
                                                </div>

                                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                                                    <div className="fm-field" style={{ margin: 0 }}>
                                                        <label className="fm-label" style={{ fontSize: 11 }}>Requester</label>
                                                        <input
                                                            className="fm-input"
                                                            value={`${taskModalItem.requester}${taskModalItem.requesterEmployeeId ? ` (${taskModalItem.requesterEmployeeId})` : ''}`}
                                                            readOnly
                                                            style={{ fontSize: 12, background: '#f8fafc' }}
                                                        />
                                                    </div>
                                                    <div className="fm-field" style={{ margin: 0 }}>
                                                        <label className="fm-label" style={{ fontSize: 11 }}>Liquidation Status</label>
                                                        <input className="fm-input" value={taskModalItem.liquidationStatus} readOnly style={{ fontSize: 12, background: '#f8fafc' }} />
                                                    </div>
                                                </div>

                                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10 }}>
                                                    <div className="fm-field" style={{ margin: 0 }}>
                                                        <label className="fm-label" style={{ fontSize: 11 }}>Total Liquidated</label>
                                                        <input className="fm-input" value={meta.totalLiquidatedFormatted} readOnly style={{ fontSize: 12, background: '#f8fafc', fontWeight: 600 }} />
                                                    </div>
                                                    <div className="fm-field" style={{ margin: 0 }}>
                                                        <label className="fm-label" style={{ fontSize: 11 }}>Leftover Cash</label>
                                                        <input className="fm-input" value={meta.leftoverCashFormatted} readOnly style={{ fontSize: 12, background: '#f8fafc' }} />
                                                    </div>
                                                    <div className="fm-field" style={{ margin: 0 }}>
                                                        <label className="fm-label" style={{ fontSize: 11 }}>Reimbursement Due</label>
                                                        <input className="fm-input" value={meta.reimbursementDueFormatted} readOnly style={{ fontSize: 12, background: '#f8fafc' }} />
                                                    </div>
                                                </div>

                                                <div className="fm-field" style={{ margin: 0 }}>
                                                    <label className="fm-label" style={{ fontSize: 11 }}>Correction Reason</label>
                                                    <input className="fm-input" value={taskModalItem.correctionReason || '—'} readOnly style={{ fontSize: 12, background: '#f8fafc' }} />
                                                </div>

                                                <div className="fm-field" style={{ margin: 0 }}>
                                                    <label className="fm-label" style={{ fontSize: 11 }}>Purpose</label>
                                                    <input className="fm-input" value={meta.purpose} readOnly style={{ fontSize: 12, background: '#f8fafc' }} />
                                                </div>

                                                <div className="fm-field" style={{ margin: 0 }}>
                                                    <label className="fm-label" style={{ fontSize: 11 }}>Expense Summary</label>
                                                    <input className="fm-input" value={meta.expenseSummary} readOnly style={{ fontSize: 12, background: '#f8fafc' }} />
                                                </div>

                                                <div className="fm-field" style={{ margin: 0 }}>
                                                    <label className="fm-label" style={{ fontSize: 11 }}>Supporting Notes / Receipt Remarks</label>
                                                    <textarea className="fm-input" rows={2} value={meta.supportingNotes} readOnly style={{ fontSize: 12, background: '#f8fafc' }} />
                                                </div>
                                            </div>
                                        </div>
                                    </div>

                                    <div className="fm-col">
                                        <div className="fm-section fm-section-card">
                                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                                                <h5 className="fm-section-title" style={{ margin: 0, border: 'none', padding: 0, display: 'flex', alignItems: 'center', gap: 6 }}>
                                                    <Users size={14} /> Operational Assignment
                                                </h5>
                                                <button
                                                    type="button"
                                                    className="evaluate-suitability-btn"
                                                    onClick={handleEvaluateSuitability}
                                                    disabled={isEvaluatingSuitability || loadingUsers}
                                                    title="Evaluate employee suitability with AI"
                                                    style={{
                                                        display: 'inline-flex',
                                                        alignItems: 'center',
                                                        gap: 5,
                                                        padding: '4px 10px',
                                                        fontSize: 11,
                                                        fontWeight: 600,
                                                        color: '#ffffff',
                                                        background: 'var(--primary, #0284c7)',
                                                        border: 'none',
                                                        borderRadius: 5,
                                                        cursor: (isEvaluatingSuitability || loadingUsers) ? 'not-allowed' : 'pointer',
                                                    }}
                                                >
                                                    {isEvaluatingSuitability ? (
                                                        <>
                                                            <Loader2 size={12} className="spin" />
                                                            <span>Evaluating...</span>
                                                        </>
                                                    ) : (
                                                        <>
                                                            <Zap size={12} />
                                                            <span>Evaluate Suitability</span>
                                                        </>
                                                    )}
                                                </button>
                                            </div>

                                            {recommendation && (
                                                <div className="emp-picker-rec-banner" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                                        <Lightbulb size={13} />
                                                        <span>Recommended: <strong>{recommendation.employeeName}</strong> {recommendation.rank ? `(Rank #${recommendation.rank})` : ''} — {recommendation.reason}</span>
                                                    </div>
                                                    <button
                                                        type="button"
                                                        onClick={() => setSelectedAssigneeId(recommendation.accountId)}
                                                        style={{
                                                            background: 'none',
                                                            border: '1px solid currentColor',
                                                            borderRadius: 4,
                                                            padding: '2px 8px',
                                                            fontSize: 11,
                                                            fontWeight: 600,
                                                            cursor: 'pointer',
                                                            color: 'inherit',
                                                        }}
                                                    >
                                                        Assign
                                                    </button>
                                                </div>
                                            )}

                                            <div className="fm-field" style={{ marginBottom: 10 }}>
                                                <label className="fm-label">
                                                    Assign To (Active STARS Employee) <span style={{ color: '#dc2626' }}>*</span>
                                                </label>
                                                {loadingUsers ? (
                                                    <div style={{ fontSize: '0.8rem', color: '#64748b', display: 'flex', alignItems: 'center', gap: 6, padding: '8px 0' }}>
                                                        <Loader2 size={13} className="spin" /> Loading employees...
                                                    </div>
                                                ) : (
                                                    <select
                                                        className="fm-select"
                                                        value={selectedAssigneeId}
                                                        onChange={e => setSelectedAssigneeId(e.target.value)}
                                                        required
                                                    >
                                                        <option value="">-- Select Assignee --</option>
                                                        {filteredAssignableUsers.map(u => (
                                                            <option key={u.id} value={u.id}>
                                                                {topRecommendedId === u.id ? '★ Best pick — ' : ''}{u.fullName}{u.role ? ` (${u.role})` : ''}{u.employeeNumber ? ` [${u.employeeNumber}]` : ''}
                                                            </option>
                                                        ))}
                                                    </select>
                                                )}
                                            </div>

                                            <input
                                                type="text"
                                                className="emp-picker-search"
                                                placeholder="Search employees…"
                                                value={assigneeSearch}
                                                onChange={(e) => setAssigneeSearch(e.target.value)}
                                            />

                                            {!loadingUsers && filteredAssignableUsers.length > 0 ? (
                                                <div className="emp-picker-list" style={{ maxHeight: 240 }}>
                                                    {filteredAssignableUsers.map((u) => {
                                                        const isSelected = selectedAssigneeId === u.id;
                                                        const recInfo = suitabilityRanks[u.id];
                                                        const isRecommended = Boolean(topRecommendedId && topRecommendedId === u.id);
                                                        const disabled = u.isAvailable === false;
                                                        return (
                                                            <div
                                                                key={u.id}
                                                                className={`emp-picker-row${isSelected ? ' selected' : ''}${isRecommended && !isSelected ? ' recommended' : ''}${disabled ? ' disabled' : ''}`}
                                                                onClick={() => {
                                                                    if (disabled) return;
                                                                    setSelectedAssigneeId(u.id);
                                                                }}
                                                            >
                                                                <input
                                                                    type="radio"
                                                                    name="liqEmp"
                                                                    className="emp-picker-radio"
                                                                    checked={isSelected}
                                                                    disabled={disabled}
                                                                    onChange={() => { }}
                                                                />
                                                                <div className="emp-picker-info">
                                                                    <span className="emp-picker-name">{u.fullName}</span>
                                                                    <div className="emp-picker-meta">
                                                                        <span className={`emp-picker-dot ${u.isAvailable !== false ? 'active' : 'leave'}`} />
                                                                        <span>{u.availabilityStatus || 'Available'}</span>
                                                                        {u.workload !== undefined && <span>{u.workload} tasks</span>}
                                                                        {u.role && <span style={{ color: '#64748b' }}>• {u.role}</span>}
                                                                    </div>
                                                                    {recInfo?.rationale && (
                                                                        <div className="emp-picker-rationale" style={{ fontSize: 10, color: 'var(--teal-dark, #007A72)', marginTop: 2, display: 'flex', alignItems: 'center', gap: 4 }}>
                                                                            <Lightbulb size={10} />
                                                                            <span>{recInfo.rationale}</span>
                                                                        </div>
                                                                    )}
                                                                </div>
                                                                {recInfo?.rank && (
                                                                    <span className="emp-picker-tag" style={{ background: 'rgba(0, 169, 157, 0.12)', color: 'var(--teal, #00A99D)', fontWeight: 700 }}>
                                                                        #{recInfo.rank}
                                                                    </span>
                                                                )}
                                                                {isRecommended && <span className="emp-picker-tag best">Best pick</span>}
                                                                {isSelected && <span className="emp-picker-tag selected-tag"><CheckCircle2 size={11} /> Selected</span>}
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            ) : !loadingUsers ? (
                                                <div className="emp-picker-empty">No eligible employees found matching search.</div>
                                            ) : null}
                                        </div>

                                        <div className="fm-section fm-section-card">
                                            <h5 className="fm-section-title">Schedule &amp; Priority</h5>
                                            <div className="fm-field-grid">
                                                <div className="fm-field" style={{ marginBottom: 0 }}>
                                                    <label className="fm-label">Priority</label>
                                                    <select
                                                        className="fm-select"
                                                        value={taskPriority}
                                                        onChange={e => setTaskPriority(e.target.value as any)}
                                                    >
                                                        <option value="Urgent">Urgent</option>
                                                        <option value="High">High</option>
                                                        <option value="Medium">Medium</option>
                                                        <option value="Low">Low</option>
                                                    </select>
                                                </div>
                                                <div className="fm-field" style={{ marginBottom: 0 }}>
                                                    <label className="fm-label">Due Date</label>
                                                    <input
                                                        type="date"
                                                        className="fm-input"
                                                        value={taskDeadline}
                                                        onChange={e => setTaskDeadline(e.target.value)}
                                                    />
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            );
                        })()}
                    </FormModal>
                </div>
            )}

            {/* Submit Correction Modal */}
            {isCorrectionModalOpen && selectedTaskForCorrection && (
                <SubmitCorrectionModal
                    isOpen={isCorrectionModalOpen}
                    task={selectedTaskForCorrection}
                    onClose={() => {
                        setIsCorrectionModalOpen(false);
                        setSelectedTaskForCorrection(null);
                    }}
                    onSubmitSuccess={updated => {
                        fetchTasks(true);
                    }}
                />
            )}

            {/* Task Detail Modal */}
            {isDetailModalOpen && selectedTaskId && (
                <TaskDetailModal
                    isOpen={isDetailModalOpen}
                    taskId={selectedTaskId}
                    onClose={() => {
                        setIsDetailModalOpen(false);
                        setSelectedTaskId(null);
                    }}
                    onUpdate={() => {
                        fetchTasks(true);
                    }}
                />
            )}
        </div>
    );
};

export default LiquidationCorrectionsView;
