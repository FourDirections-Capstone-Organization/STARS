import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
    FileText,
    CheckCircle2,
    Clock,
    RefreshCw,
    Search,
    Copy,
    Check,
    Send,
    ExternalLink,
    Truck,
    Building,
    Phone,
    Mail,
    MapPin,
    DollarSign,
    X,
    Filter,
    ChevronLeft,
    ChevronRight,
    AlertCircle,
    AlertTriangle,
    Calendar,
    Sparkles,
    FileCheck,
    ArrowRight,
    Upload,
    Package,
    ClipboardCheck,
    PlusCircle,
    Zap,
    Loader2,
    Lightbulb,
    Users,
} from 'lucide-react';
import api from '../../api';
import InvoicePdfCard from './InvoicePdfCard';
import { aiService, SuitabilityResponseDTO } from '../../services/aiService';
import { suitabilityCache, reRankSuitabilityItems } from '../../services/suitabilityCache';
import { useToast } from '../Toast/Toast';
import { FomsEndorsementItem, FomsEndorsementPanelProps, SubmitSignedEndorsementPayload } from './types';
import FormModal from '../FormModal/FormModal';
import ProofFileInput from '../ProofFileInput/ProofFileInput';
import { uploadFomsProof } from '../../services/fomsProofUpload';
import { ActionsDropdown } from '../ui/DataTable';
import StatusCard from '../StatusCard/StatusCard';
import '../ui/DataTable.css';
import '../PreDeliveryTab/PreDeliveryTab.css';
import './FomsFinancialMetricsView.css';

// Defect #103: an endorsement whose wet-signed copy was recorded (or whose STARS task is done) moves
// out of "Active Endorsement Tasks" into its own "Completed Endorsements" section.
export const isEndorsementCompleted = (item: FomsEndorsementItem): boolean => {
    if (item.endorsementStatus === 'Endorsed' || item.endorsementStatus === 'Completed') return true;
    const s = (item.taskStatus || '').toLowerCase();
    return s === 'completed' || s === 'done';
};

export const FomsEndorsementPanel: React.FC<FomsEndorsementPanelProps> = ({
    onOpenTask,
    onViewClientTasks,
    onCreateTaskForEndorsement,
    onNavigateToCreateTask,
    initialSubTab = 'pending',
}) => {
    const [endorsements, setEndorsements] = useState<FomsEndorsementItem[]>([]);
    // Task Creation modal state (STARS #75)
    const [taskModalItem, setTaskModalItem] = useState<FomsEndorsementItem | null>(null);
    const [assignableUsers, setAssignableUsers] = useState<Array<{
        id: string;
        fullName: string;
        role?: string;
        employeeNumber?: string;
        workload?: number;
        isAvailable?: boolean;
        availabilityStatus?: string;
        department?: string;
        teamName?: string;
    }>>([]);
    const [loadingUsers, setLoadingUsers] = useState(false);
    const [selectedAssigneeId, setSelectedAssigneeId] = useState('');
    const [assigneeSearch, setAssigneeSearch] = useState('');
    const [isEvaluatingSuitability, setIsEvaluatingSuitability] = useState(false);
    const [suitabilityRanks, setSuitabilityRanks] = useState<Record<string, { rank?: number; rationale?: string; score: number }>>({});
    const [recommendation, setRecommendation] = useState<{ accountId: string; employeeName: string; reason: string; employeeNumber?: string; rank?: number } | null>(null);
    const [includeEndorsementDetails, setIncludeEndorsementDetails] = useState(true);
    const [taskTitle, setTaskTitle] = useState('');
    const [taskDescription, setTaskDescription] = useState('');
    const [endorsementDetails, setEndorsementDetails] = useState({
        amount: '',
        billingDate: '',
        dueDate: '',
        dueTerms: '30 days upon receipt',
        address: '',
        contactPerson: '',
        contactNumber: '',
        email: '',
        documentUrl: '',
        remarks: '',
    });
    const [taskPriority, setTaskPriority] = useState<'High' | 'Medium' | 'Low'>('High');
    const [taskDeadline, setTaskDeadline] = useState('');
    const [creatingTask, setCreatingTask] = useState(false);
    // Session-only bridge until the refetch after task creation lands; never persisted (Defect #97).
    const [createdItemIds, setCreatedItemIds] = useState<Set<string>>(() => new Set());

    const [activeSubTab, setActiveSubTab] = useState<'pending' | 'active' | 'completed'>(
        initialSubTab === 'active' || initialSubTab === 'completed' ? initialSubTab : 'pending'
    );
    const [searchQuery, setSearchQuery] = useState('');
    const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'endorsed' | 'failed'>('all');
    const [copiedKey, setCopiedKey] = useState<string | null>(null);
    const { success: toastSuccess, error: toastError, info: toastInfo } = useToast();

    // Pagination state
    const [currentPage, setCurrentPage] = useState<number>(1);
    const pageSize = 6;

    // Modal state for Submitting Signed Endorsement Copy
    const [signingItem, setSigningItem] = useState<FomsEndorsementItem | null>(null);
    const [signForm, setSignForm] = useState({
        actualReceivedDate: new Date().toISOString().substring(0, 10),
        signedCopyUrl: '',
        deliveryRemarks: 'Official invoice document received and endorsed with wet signature.',
    });
    const [submittingSign, setSubmittingSign] = useState(false);
    // Defect #97: the signed receiving copy is uploaded as a file, not typed as a URL.
    const [signFile, setSignFile] = useState<File | null>(null);
    const [signFileError, setSignFileError] = useState<string | null>(null);
    const [signUploadProgress, setSignUploadProgress] = useState<number | null>(null);

    useEffect(() => {
        setSignFile(null);
        setSignFileError(null);
        setSignUploadProgress(null);
    }, [signingItem]);

    // Helper: Determine if an item has been created as an operational task in STARS.
    // Defect #97: decided by backend state only (no localStorage override), so Pending vs Active never goes stale.
    const isItemCreatedAsTask = useCallback((item: FomsEndorsementItem): boolean => {
        // 1. Backend: a STARS user created and linked the operational task
        if (item.isStarsTaskCreated === true) return true;

        // 2. Just created in this session, before the refetch returns
        if (createdItemIds.has(item.id) || (item.taskId && createdItemIds.has(item.taskId)) || createdItemIds.has(item.invoiceNumber)) {
            return true;
        }

        // 3. Completed or in-progress tasks in STARS are already active tasks
        if (item.endorsementStatus === 'Endorsed' || item.endorsementStatus === 'Completed') return true;
        if (item.signedReceivingCopyUrl || item.actualReceivedDate) return true;
        const s = (item.taskStatus || '').toLowerCase();
        if (s === 'completed' || s === 'done' || s === 'in progress' || s === 'inprogress' || s === 'in review') {
            return true;
        }

        return false;
    }, [createdItemIds]);

    // Fetch live endorsement tasks from STARS database
    const fetchLiveEndorsements = useCallback(async () => {
        try {
            // Priority 1: Direct structured records from STARS database (GET /api/foms-integration/endorsements)
            try {
                const directRes = await api.get('/api/foms-integration/endorsements');
                const directData = directRes.data;
                const itemsList: any[] = directData?.isSuccess && Array.isArray(directData.data)
                    ? directData.data
                    : Array.isArray(directData?.data?.items)
                        ? directData.data.items
                        : Array.isArray(directData)
                            ? directData
                            : [];
                const directItems: FomsEndorsementItem[] = itemsList.map((d: any) => {
                    const calculatedDue = d.calculatedPaymentDueDate ||
                        (d.actualReceivedDate ? new Date(new Date(d.actualReceivedDate).getTime() + 30 * 86400000).toISOString() : null);

                    return {
                        ...d,
                        calculatedPaymentDueDate: calculatedDue,
                    };
                });
                setEndorsements(directItems);
                return;
            } catch {
                // Fallback to /api/Task only when primary endpoint errors
            }

            // Priority 2: Fallback Query Tasks matching [FOMS Endorsement]
            let items: any[] = [];
            try {
                const res = await api.get('/api/Task?search=[FOMS Endorsement]&pageSize=30');
                const data = res.data;
                items = data.isSuccess && Array.isArray(data.data?.items)
                    ? data.data.items
                    : data.isSuccess && Array.isArray(data.data)
                        ? data.data
                        : [];
            } catch {
                items = [];
            }

            if (items.length > 0) {
                const mapped: FomsEndorsementItem[] = items.map((t: any) => {
                    const desc = t.description || '';
                    const invoiceMatch = desc.match(/Deliver finalized invoice\s+([A-Za-z0-9-]+)\s+to client/i) || t.title.match(/Invoice\s+([A-Za-z0-9-]+)/i);
                    const amountMatch = desc.match(/Amount:\s*₱?([^\n]+)/i);
                    const addressMatch = desc.match(/(?:Address|Delivery Address):\s*([^\n]+)/i);
                    const contactMatch = desc.match(/(?:Contact|Contact Person|Receiving Contact):\s*([^\n]+)/i);
                    const emailMatch = desc.match(/(?:Email|Finance Email):\s*([^\n]+)/i);
                    const docMatch = desc.match(/Document:\s*([^\n]+)/i);

                    let contactPerson: string | undefined;
                    let contactPhone: string | undefined;
                    if (contactMatch) {
                        const fullContact = contactMatch[1].trim();
                        const pMatch = fullContact.match(/\(([^)]+)\)/);
                        if (pMatch) {
                            contactPhone = pMatch[1].trim();
                            contactPerson = fullContact.replace(/\([^)]+\)/, '').trim();
                        } else {
                            contactPerson = fullContact;
                        }
                    }

                    const invoiceNo = invoiceMatch ? invoiceMatch[1].trim() : (t.title.match(/Invoice\s+([A-Za-z0-9-]+)/i)?.[1] || 'INV-2026-LIVE');
                    const cleanAmount = amountMatch ? parseFloat(amountMatch[1].replace(/,/g, '')) || 89500 : 89500;
                    const assignee = t.assignees && t.assignees.length > 0 ? t.assignees[0].fullName : 'Optimal Coordinator';

                    const titleParts = (t.title || '').split(/\s+-\s+/);
                    const parsedClientName = titleParts.length > 1
                        ? titleParts.slice(1).join(' - ').trim()
                        : t.title.replace(/^\[(FOMS|Invoice)\s+Endorsement\]\s*(Invoice\s+[A-Za-z0-9-]+\s*-\s*)?/i, '').trim() || 'Client Company';

                    const isDone = t.status === 3 || t.taskStatus === 'Completed';
                    const actualReceived = isDone ? (t.updatedAt ? t.updatedAt.substring(0, 10) : (t.createdAt ? t.createdAt.substring(0, 10) : new Date().toISOString().substring(0, 10))) : null;
                    const calculatedDue = actualReceived ? new Date(new Date(actualReceived).getTime() + 30 * 86400000).toISOString() : null;

                    const billingMatch = desc.match(/Billing Date:\s*([^\n]+)/i);
                    const dueMatch = desc.match(/Due Date:\s*([^\n]+)/i);
                    const parsedBilling = billingMatch && !/N\/A/i.test(billingMatch[1]) ? billingMatch[1].trim() : null;
                    const parsedDue = dueMatch && !/N\/A|30 days upon receipt/i.test(dueMatch[1]) ? dueMatch[1].trim() : null;

                    return {
                        id: `live-endorse-${t.id}`,
                        taskId: t.id,
                        taskNumber: t.taskNumber || t.taskReferenceNumber || 'TK-LIVE',
                        invoiceNumber: invoiceNo,
                        clientName: parsedClientName,
                        clientAddress: addressMatch ? addressMatch[1].trim() : undefined,
                        clientContactPerson: contactPerson,
                        clientContactNumber: contactPhone,
                        clientEmail: emailMatch && emailMatch[1].trim() !== 'N/A' ? emailMatch[1].trim() : undefined,
                        invoiceAmount: cleanAmount,
                        // Never fabricate dates (Defect #81): prefer FOMS Billing/Due dates from description before task timestamps
                        billingDate: parsedBilling || t.createdAt || null,
                        dueDate: parsedDue || t.deadline || null,
                        invoiceDocumentUrl: docMatch && docMatch[1] !== 'Attached in FOMS' ? docMatch[1] : undefined,
                        signedReceivingCopyUrl: isDone && docMatch ? docMatch[1] : null,
                        actualReceivedDate: actualReceived,
                        deliveryRemarks: isDone ? 'Official invoice document received and endorsed with wet signature.' : null,
                        endorsementStatus: isDone ? 'Completed' : 'PendingEndorsement',
                        fomsSyncStatus: t.fomsSyncStatus || (isDone ? 'Synced' : 'Pending'),
                        fomsSyncAttempts: 0,
                        lastSyncedAt: t.updatedAt || null,
                        calculatedPaymentDueDate: calculatedDue,
                        assignedCoordinatorName: assignee,
                        taskStatus: t.status === 1 ? 'In Progress' : isDone ? 'Completed' : 'Not Started',
                    };
                });

                setEndorsements(mapped);
            } else {
                setEndorsements([]);
            }
        } catch {
            setEndorsements([]);
        }
    }, [isItemCreatedAsTask]);

    useEffect(() => {
        fetchLiveEndorsements();
    }, [fetchLiveEndorsements]);

    // Copy helper
    const handleCopy = (text: string, key: string) => {
        navigator.clipboard?.writeText(text);
        setCopiedKey(key);
        setTimeout(() => setCopiedKey(null), 2000);
    };

    // Currency helper
    const formatCurrency = (val: number) => {
        return `₱${val.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    };

    // Handler: Open Task Creation modal pre-filled with real endorsement details (STARS #75)
    const handleCreateStarsTask = async (item: FomsEndorsementItem) => {
        // Inactive Account Gate Enforcement: Block new client-linked tasks if client is Inactive
        if (String((item as any).clientStatus).toLowerCase() === 'inactive' || (item as any).isInactive) {
            toastError('Client account is inactive in FOMS. Tasks cannot be created for inactive accounts.');
            return;
        }

        if (onNavigateToCreateTask) {
            onNavigateToCreateTask({ source: 'foms_endorsement', item });
            return;
        }

        const amountStr = item.invoiceAmount
            ? `₱${item.invoiceAmount.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
            : '₱0.00';
        const rawDeadline = item.dueDate || new Date(Date.now() + 30 * 86400000).toISOString();
        const dateOnly = rawDeadline.includes('T') ? rawDeadline.split('T')[0] : rawDeadline.substring(0, 10);
        const billingDateOnly = item.billingDate
            ? (item.billingDate.includes('T') ? item.billingDate.split('T')[0] : item.billingDate.substring(0, 10))
            : '';
        const dueDateOnly = item.dueDate
            ? (item.dueDate.includes('T') ? item.dueDate.split('T')[0] : item.dueDate.substring(0, 10))
            : '';

        setTaskModalItem(item);
        setTaskTitle(`[FOMS Endorsement] Invoice ${item.invoiceNumber} - ${item.clientName}`);
        setTaskDescription(
            `Deliver finalized invoice ${item.invoiceNumber} to client ${item.clientName} for official receiving endorsement and wet signature.`
        );
        setIncludeEndorsementDetails(true);
        setEndorsementDetails({
            amount: amountStr,
            billingDate: billingDateOnly,
            dueDate: dueDateOnly,
            dueTerms: '30 days upon receipt',
            address: item.clientAddress || 'Client Office Address',
            contactPerson: item.clientContactPerson || 'Client Finance Representative',
            contactNumber: item.clientContactNumber || '',
            email: item.clientEmail || 'N/A',
            documentUrl: item.invoiceDocumentUrl || 'Attached in FOMS',
            remarks: item.deliveryRemarks || '',
        });
        setTaskPriority('High');
        setTaskDeadline(dateOnly);
        setSelectedAssigneeId('');
        setAssigneeSearch('');
        setSuitabilityRanks({});
        setRecommendation(null);

        setLoadingUsers(true);
        try {
            const res = await api.get('/api/Task/assignable-users?pageNumber=1&pageSize=100');
            const list = res.data?.data?.items || res.data?.data || (Array.isArray(res.data) ? res.data : []);
            const normalized = list
                .map((u: any) => ({
                    id: String(u.userId || u.id || ''),
                    fullName: u.fullName || `${u.firstName || ''} ${u.lastName || ''}`.trim() || u.email || 'Unknown Employee',
                    role: u.roleName || u.role,
                    employeeNumber: u.employeeNumber,
                    workload: typeof u.activeTaskCount === 'number' ? u.activeTaskCount : (typeof u.workload === 'number' ? u.workload : undefined),
                    isAvailable: u.isAvailable !== false && u.availabilityStatus !== 'Offline' && u.availabilityStatus !== 'On Leave',
                    availabilityStatus: u.availabilityStatus || (u.isAvailable === false ? 'Unavailable' : 'Available'),
                    department: u.departmentName || u.department,
                    teamName: u.teamName,
                }))
                .filter((u: any) => u.id.length > 0);
            setAssignableUsers(normalized);
        } catch {
            setAssignableUsers([]);
            toastError('Failed to load assignable STARS employees.');
        } finally {
            setLoadingUsers(false);
        }
    };

    const handleEvaluateSuitability = useCallback(async () => {
        if (isEvaluatingSuitability) return;
        const taskId = taskModalItem?.taskId && !String(taskModalItem.taskId).startsWith('live-endorse-')
            ? taskModalItem.taskId
            : undefined;
        const cacheKey = suitabilityCache.generateKey({
            taskId,
            classification: 0,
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
                const res = await aiService.getSuitabilityPreview(undefined, 0, 1, 20);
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
            console.error('Failed to evaluate suitability in FomsEndorsementPanel:', err);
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

    // Handler: Submit Task Creation modal (requires active STARS employee selection)
    const handleSubmitCreateTask = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!taskModalItem) return;

        if (!selectedAssigneeId) {
            toastError('Please select an active STARS employee to assign this task.');
            return;
        }

        setCreatingTask(true);
        try {
            const priorityLevel = taskPriority === 'High' ? 2 : taskPriority === 'Medium' ? 1 : 0;
            const deadlineIso = taskDeadline
                ? new Date(`${taskDeadline}T23:59:59.000Z`).toISOString()
                : (taskModalItem.dueDate || new Date(Date.now() + 30 * 86400000).toISOString());

            const contactLine = `${endorsementDetails.contactPerson || 'Client Finance Representative'}${endorsementDetails.contactNumber ? ` (${endorsementDetails.contactNumber})` : ''}`;
            const fullDescription = includeEndorsementDetails
                ? [
                    taskDescription.trim(),
                    `Amount: ${endorsementDetails.amount || '₱0.00'}`,
                    endorsementDetails.billingDate ? `Billing Date: ${endorsementDetails.billingDate}` : '',
                    `Due Date: ${endorsementDetails.dueDate || endorsementDetails.dueTerms || '30 days upon receipt'}`,
                    `Address: ${endorsementDetails.address || 'Client Office Address'}`,
                    `Contact: ${contactLine}`,
                    `Email: ${endorsementDetails.email || 'N/A'}`,
                    `Document: ${endorsementDetails.documentUrl || 'Attached in FOMS'}`,
                    endorsementDetails.remarks ? `Remarks: ${endorsementDetails.remarks}` : '',
                ].filter(Boolean).join('\n')
                : taskDescription.trim();

            const taskPayload = {
                title: taskTitle.trim() || `[FOMS Endorsement] Invoice ${taskModalItem.invoiceNumber} - ${taskModalItem.clientName}`,
                description: fullDescription,
                category: 'Financial Operations',
                classification: 0,
                assignmentScope: 0,
                priority: taskPriority,
                priorityLevel,
                deadline: deadlineIso,
                assignedUserIds: [selectedAssigneeId],
            };

            let createdTaskId = taskModalItem.taskId;
            const createRes = await api.post('/api/Task', taskPayload);
            const data = createRes.data?.data || createRes.data;
            createdTaskId = data?.id || data?.taskId || data?.Id || createdTaskId;

            if (createdTaskId) {
                await api.post('/api/foms-integration/tasks/link-endorsement', {
                    taskId: createdTaskId,
                    invoiceNumber: taskModalItem.invoiceNumber,
                    clientName: taskModalItem.clientName,
                    invoiceAmount: taskModalItem.invoiceAmount,
                }).catch(() => { });
            }

            setCreatedItemIds(prev => {
                const next = new Set(prev);
                next.add(taskModalItem.id);
                if (taskModalItem.taskId) next.add(taskModalItem.taskId);
                if (createdTaskId) next.add(createdTaskId);
                if (taskModalItem.invoiceNumber) next.add(taskModalItem.invoiceNumber);
                return next;
            });

            if (onCreateTaskForEndorsement) {
                onCreateTaskForEndorsement(taskModalItem);
            }

            const assignedEmp = assignableUsers.find(u => u.id === selectedAssigneeId);
            toastSuccess(`Operational task created for Invoice ${taskModalItem.invoiceNumber} and assigned to ${assignedEmp?.fullName || 'selected employee'}.`);
            setTaskModalItem(null);
            await fetchLiveEndorsements();
        } catch (err: any) {
            toastError(err?.response?.data?.message || err?.message || 'Failed to create STARS task for endorsement.');
        } finally {
            setCreatingTask(false);
        }
    };

    // Segregate pending (awaiting STARS task) vs active tasks
    // Three mutually exclusive buckets; completed wins so a finished endorsement transfers automatically (#103).
    const pendingEndorsements = useMemo(() => {
        return endorsements.filter(item => !isEndorsementCompleted(item) && !isItemCreatedAsTask(item));
    }, [endorsements, isItemCreatedAsTask]);

    const activeEndorsements = useMemo(() => {
        return endorsements.filter(item => !isEndorsementCompleted(item) && isItemCreatedAsTask(item));
    }, [endorsements, isItemCreatedAsTask]);

    // Newest first by actual received date, falling back to last sync time.
    const completedEndorsements = useMemo(() => {
        const stamp = (i: FomsEndorsementItem) => {
            const t = new Date(i.actualReceivedDate || i.lastSyncedAt || 0).getTime();
            return Number.isNaN(t) ? 0 : t;
        };
        return endorsements.filter(isEndorsementCompleted).sort((a, b) => stamp(b) - stamp(a));
    }, [endorsements]);

    // Filtered list based on activeSubTab
    const filteredEndorsements = useMemo(() => {
        const query = searchQuery.trim().toLowerCase();
        const list = activeSubTab === 'pending'
            ? pendingEndorsements
            : activeSubTab === 'completed' ? completedEndorsements : activeEndorsements;

        return list.filter(item => {
            if (query) {
                const matchInv = item.invoiceNumber.toLowerCase().includes(query);
                const matchClient = item.clientName.toLowerCase().includes(query);
                const matchCoord = (item.assignedCoordinatorName || '').toLowerCase().includes(query);
                const matchTk = item.taskNumber.toLowerCase().includes(query);
                const matchAddr = (item.clientAddress || '').toLowerCase().includes(query);
                if (!matchInv && !matchClient && !matchCoord && !matchTk && !matchAddr) return false;
            }

            if (activeSubTab === 'active') {
                if (statusFilter === 'all') return true;
                if (statusFilter === 'pending') return item.endorsementStatus === 'PendingEndorsement';
                if (statusFilter === 'endorsed') return (item.endorsementStatus === 'Endorsed' || item.endorsementStatus === 'Completed' || item.fomsSyncStatus === 'Synced') && item.fomsSyncStatus !== 'Failed';
                if (statusFilter === 'failed') return item.fomsSyncStatus === 'Failed';
            }
            return true;
        });
    }, [pendingEndorsements, activeEndorsements, completedEndorsements, activeSubTab, searchQuery, statusFilter]);

    // Pagination calculations
    const totalPages = Math.max(1, Math.ceil(filteredEndorsements.length / pageSize));
    const paginatedEndorsements = useMemo(() => {
        const startIndex = (currentPage - 1) * pageSize;
        return filteredEndorsements.slice(startIndex, startIndex + pageSize);
    }, [filteredEndorsements, currentPage, pageSize]);

    useEffect(() => {
        if (currentPage > totalPages) {
            setCurrentPage(1);
        }
    }, [totalPages, currentPage]);

    // Reset pagination on subtab or search change
    useEffect(() => {
        setCurrentPage(1);
    }, [activeSubTab, searchQuery, statusFilter]);

    // Retry state
    const [retryingId, setRetryingId] = useState<string | null>(null);
    const [retryingAll, setRetryingAll] = useState(false);

    // KPI Counters
    const totalCount = endorsements.length;
    const pendingCount = endorsements.filter(e => e.endorsementStatus === 'PendingEndorsement').length;
    const endorsedCount = endorsements.filter(e => e.endorsementStatus === 'Endorsed' || e.endorsementStatus === 'Completed').length;
    const failedCount = endorsements.filter(e => e.fomsSyncStatus === 'Failed').length;
    // Filter chips count only the Active tab's own rows (completed ones live in their own tab, #103).
    const activeChipCounts = useMemo(() => {
        let pending = 0, synced = 0, failed = 0;
        for (const e of activeEndorsements) {
            if (e.endorsementStatus === 'PendingEndorsement') pending++;
            if (e.fomsSyncStatus === 'Synced') synced++;
            if (e.fomsSyncStatus === 'Failed') failed++;
        }
        return { pending, synced, failed };
    }, [activeEndorsements]);
    const totalExposure = endorsements.reduce((acc, e) => acc + (e.invoiceAmount || 0), 0);

    // Submit Signed Endorsement Copy
    const handleSubmitSignedCopy = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!signingItem) return;

        setSubmittingSign(true);

        const actualDate = new Date(signForm.actualReceivedDate);
        const calculated30DayDue = new Date(actualDate.getTime() + 30 * 86400000).toISOString();
        let explicitSignedUrl = signForm.signedCopyUrl.trim() || undefined;

        if (signFile) {
            if (!signingItem.taskId) {
                toastError('Cannot upload the signed copy: Task ID is missing.');
                setSubmittingSign(false);
                return;
            }
            try {
                setSignUploadProgress(0);
                const uploaded = await uploadFomsProof(signingItem.taskId, signFile, setSignUploadProgress);
                explicitSignedUrl = uploaded.signedUrl;
            } catch (err: any) {
                toastError(err?.response?.data?.message || err?.message || 'Failed to upload the signed receiving copy.');
                setSubmittingSign(false);
                setSignUploadProgress(null);
                return;
            }
        }

        try {
            // Defect #97: a failed save is reported and leaves the modal open; local state changes only on success.
            let saved: Partial<FomsEndorsementItem> | null = null;
            try {
                const res = await api.put(`/api/foms-integration/tasks/${signingItem.taskId}/sign-endorsement`, {
                    actualReceivedDate: new Date(signForm.actualReceivedDate).toISOString(),
                    signedCopyUrl: explicitSignedUrl,
                    deliveryRemarks: signForm.deliveryRemarks.trim(),
                });
                if (res?.data?.isSuccess === false) {
                    throw new Error(res.data?.message || 'Failed to record the signed receiving copy.');
                }
                saved = res?.data?.data && typeof res.data.data === 'object' ? res.data.data : null;
            } catch (err: any) {
                toastError(err?.response?.data?.message || err?.message || 'Failed to record the signed receiving copy. Please try again.');
                return;
            }

            // Update item in state, preferring what the backend actually saved
            setEndorsements(prev =>
                prev.map(item => {
                    if (item.id === signingItem.id || item.taskId === signingItem.taskId) {
                        return {
                            ...item,
                            endorsementStatus: saved?.endorsementStatus || 'Endorsed',
                            fomsSyncStatus: saved?.fomsSyncStatus || item.fomsSyncStatus,
                            actualReceivedDate: saved?.actualReceivedDate || new Date(signForm.actualReceivedDate).toISOString(),
                            signedReceivingCopyUrl: saved?.signedReceivingCopyUrl || explicitSignedUrl || item.signedReceivingCopyUrl || null,
                            deliveryRemarks: signForm.deliveryRemarks.trim(),
                            calculatedPaymentDueDate: calculated30DayDue,
                            lastSyncedAt: saved?.lastSyncedAt ?? item.lastSyncedAt ?? null,
                        };
                    }
                    return item;
                })
            );

            toastSuccess(
                `Signed copy recorded! 30-day payment clock triggered (Due: ${new Date(calculated30DayDue).toLocaleDateString()})`
            );
            setSigningItem(null);
        } finally {
            setSubmittingSign(false);
            setSignUploadProgress(null);
        }
    };

    // Resend Callback to FOMS (POST /api/foms-integration/tasks/{taskId}/resend)
    const handleResendCallback = async (item: FomsEndorsementItem) => {
        if (!item.taskId) {
            toastError('Cannot retry sync: Task ID is missing.');
            return;
        }
        setRetryingId(item.id);
        try {
            await api.post(`/api/foms-integration/tasks/${item.taskId}/resend`, {});
            setEndorsements(prev =>
                prev.map(e => e.id === item.id || e.taskId === item.taskId
                    ? { ...e, fomsSyncStatus: 'Synced', lastSyncError: null, lastSyncedAt: new Date().toISOString() }
                    : e
                )
            );
            toastSuccess(`Sent endorsement completion callback to FOMS for invoice ${item.invoiceNumber}`);
        } catch (err: any) {
            toastError(err?.response?.data?.message || err?.message || `Failed to re-sync invoice ${item.invoiceNumber} to FOMS`);
        } finally {
            setRetryingId(null);
        }
    };

    // Retry all failed sync callbacks
    const handleRetryAllFailed = async () => {
        const failedItems = endorsements.filter(e => e.fomsSyncStatus === 'Failed' && e.taskId);
        if (failedItems.length === 0) return;
        setRetryingAll(true);
        // Defect #97: only endorsements whose resend actually succeeded become Synced.
        const syncedTaskIds = new Set<string>();
        try {
            for (const item of failedItems) {
                try {
                    await api.post(`/api/foms-integration/tasks/${item.taskId}/resend`, {});
                    syncedTaskIds.add(item.taskId);
                } catch {
                    // keep it Failed and continue with the rest
                }
            }
            if (syncedTaskIds.size > 0) {
                const syncedAt = new Date().toISOString();
                setEndorsements(prev =>
                    prev.map(e => e.fomsSyncStatus === 'Failed' && syncedTaskIds.has(e.taskId)
                        ? { ...e, fomsSyncStatus: 'Synced', lastSyncError: null, lastSyncedAt: syncedAt }
                        : e
                    )
                );
            }
            const failedCountAfter = failedItems.length - syncedTaskIds.size;
            if (failedCountAfter === 0) {
                toastSuccess(`Re-synchronized ${syncedTaskIds.size} of ${failedItems.length} failed endorsement callback(s) to FOMS.`);
            } else {
                toastError(`Re-synchronized ${syncedTaskIds.size} of ${failedItems.length} failed endorsement callback(s) to FOMS. ${failedCountAfter} still failed.`);
            }
        } finally {
            setRetryingAll(false);
        }
    };

    return (
        <div className="foms-graph-panel">
            {/* ── Top Hero Banner & 4-Stage Endorsement Lifecycle ── */}
            <div className="foms-graph-hero">
                <div className="foms-graph-hero-top">
                    <div className="foms-graph-hero-content">
                        <h2 className="foms-graph-hero-title">
                            Finalized Invoice Endorsement
                        </h2>
                        <p className="foms-graph-hero-desc">
                            STARS receives finalized invoice endorsement requests from FOMS, displays them first for operational review,
                            allows coordinators to create assigned delivery tasks in STARS (like in DMS), and upon wet-signature sign-off,
                            returns the signed receiving copy to FOMS to trigger the <strong>30-day payment term calculation</strong>.
                        </p>
                    </div>
                    <button
                        type="button"
                        className="pre-delivery-btn"
                        onClick={fetchLiveEndorsements}
                        title="Refresh endorsement records from STARS and FOMS"
                    >
                        <RefreshCw size={14} /> Refresh Endorsements
                    </button>
                </div>

                <div className="foms-graph-pipeline">
                    <div className="foms-pipeline-step done">
                        <div className="foms-pipeline-dot">1</div>
                        <div className="foms-pipeline-text">
                            <span className="foms-step-title">FOMS Finalized Invoice</span>
                            <span className="foms-step-sub">Inbound Webhook</span>
                        </div>
                    </div>
                    <ChevronRight size={16} className="foms-pipeline-arrow" />
                    <div className="foms-pipeline-step done">
                        <div className="foms-pipeline-dot">2</div>
                        <div className="foms-pipeline-text">
                            <span className="foms-step-title">Create STARS Task</span>
                            <span className="foms-step-sub">Operational Dispatch</span>
                        </div>
                    </div>
                    <ChevronRight size={16} className="foms-pipeline-arrow" />
                    <div className="foms-pipeline-step done">
                        <div className="foms-pipeline-dot">3</div>
                        <div className="foms-pipeline-text">
                            <span className="foms-step-title">Client Wet Signature</span>
                            <span className="foms-step-sub">Signed Receiving Copy</span>
                        </div>
                    </div>
                    <ChevronRight size={16} className="foms-pipeline-arrow" />
                    <div className="foms-pipeline-step active">
                        <div className="foms-pipeline-dot">4</div>
                        <div className="foms-pipeline-text">
                            <span className="foms-step-title">30-Day Payment Clock</span>
                            <span className="foms-step-sub">Activated in FOMS</span>
                        </div>
                    </div>
                </div>
            </div>

            {/* ── 4 KPI Stats Row (Always visible above subtabs like in DMS PreDeliveryTab) ── */}
            <div className="stats-row" style={{ padding: 0, marginBottom: 20 }}>
                <StatusCard
                    icon={<Truck size={20} strokeWidth={2.3} />}
                    variant="teal"
                    label="IN DELIVERY PIPELINE"
                    value={totalCount}
                    subtext="Total invoice delivery tasks"
                />
                <StatusCard
                    icon={<Clock size={20} strokeWidth={2.3} />}
                    variant="warning"
                    label="PENDING CLIENT SIGN-OFF"
                    value={pendingCount}
                    subtext="Awaiting physical wet signature"
                />
                <StatusCard
                    icon={<FileCheck size={20} strokeWidth={2.3} />}
                    variant="success"
                    label="ENDORSED & TRANSMITTED"
                    value={endorsedCount}
                    subtext="30-day payment term activated in FOMS"
                />
                <StatusCard
                    icon={<DollarSign size={20} strokeWidth={2.3} />}
                    variant="info"
                    label="TOTAL DELIVERY EXPOSURE"
                    value={formatCurrency(totalExposure)}
                    subtext="Total finalized billing in endorsement"
                />
            </div>

            {/* ── Sub-navigation Tabs (matching DMS PreDeliveryTab) ── */}
            <div className="pre-delivery-nav-tabs" style={{ marginBottom: 16 }}>
                <button
                    type="button"
                    className={`pre-delivery-tab-btn ${activeSubTab === 'pending' ? 'active' : ''}`}
                    onClick={() => setActiveSubTab('pending')}
                >
                    <Package size={16} />
                    Awaiting STARS Task
                    <span className="pre-delivery-tab-count">{pendingEndorsements.length}</span>
                </button>
                <button
                    type="button"
                    className={`pre-delivery-tab-btn ${activeSubTab === 'active' ? 'active' : ''}`}
                    onClick={() => setActiveSubTab('active')}
                >
                    <ClipboardCheck size={16} />
                    Active Endorsement Tasks
                    <span className="pre-delivery-tab-count">{activeEndorsements.length}</span>
                </button>
                <button
                    type="button"
                    className={`pre-delivery-tab-btn ${activeSubTab === 'completed' ? 'active' : ''}`}
                    onClick={() => setActiveSubTab('completed')}
                    data-testid="completed-endorsements-tab"
                >
                    <CheckCircle2 size={16} />
                    Completed Endorsements
                    <span className="pre-delivery-tab-count">{completedEndorsements.length}</span>
                </button>
            </div>

            {/* ── Table Card ── */}
            <div className="table-card foms-table-card">
                <div className="table-card-header">
                    <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <FileText size={18} style={{ color: 'var(--teal, #00A99D)' }} />
                            <h3 className="table-card-title">
                                {activeSubTab === 'pending'
                                    ? 'Invoices Awaiting STARS Task Assignment'
                                    : activeSubTab === 'completed'
                                        ? 'Completed Invoice Endorsements'
                                        : 'Active STARS Endorsement Delivery Tasks'}
                            </h3>
                            <span className="foms-live-beacon" style={{ fontSize: '0.72rem', padding: '0.2rem 0.6rem' }}>
                                <span className="foms-beacon-dot" /> Live FOMS Sync
                            </span>
                        </div>
                        <p style={{ fontSize: '0.78rem', color: 'var(--tt, #6B7280)', margin: '0.25rem 0 0' }}>
                            {activeSubTab === 'pending'
                                ? 'Finalized invoices transmitted from FOMS awaiting operational task creation in STARS. Click "Create Task" to dispatch for delivery and wet-signature endorsement.'
                                : activeSubTab === 'completed'
                                    ? 'Invoices delivered and endorsed with a signed receiving copy. Completed endorsements move here automatically, newest first.'
                                    : 'Physical invoice deliveries in progress. Submitting the signed receiving copy transmits the exact receipt date to FOMS to begin the 30-day term.'}
                        </p>
                    </div>

                    <span className="table-card-results-info">
                        {filteredEndorsements.length} total invoice{filteredEndorsements.length !== 1 ? 's' : ''}
                    </span>
                </div>

                <div className="table-card-filter-bar" style={{ padding: '0 20px 14px' }}>
                    {/* Search */}
                    <div className="table-card-search-input-wrap">
                        <Search size={14} className="table-card-search-icon" />
                        <input
                            type="text"
                            className="table-card-search-input"
                            placeholder="Search invoice, client, or courier..."
                            value={searchQuery}
                            onChange={e => setSearchQuery(e.target.value)}
                        />
                        {searchQuery && (
                            <button
                                type="button"
                                className="foms-search-clear"
                                onClick={() => setSearchQuery('')}
                            >
                                <X size={12} />
                            </button>
                        )}
                    </div>

                    {/* Status Filter Chips (for active tasks view) */}
                    {activeSubTab === 'active' && (
                        <div className="foms-filter-chips">
                            {[
                                { key: 'all', label: 'All Invoices', count: activeEndorsements.length },
                                { key: 'pending', label: 'Pending Sign-off', count: activeChipCounts.pending, variantClass: 'chip-warning' },
                                { key: 'endorsed', label: 'Endorsed & Synced', count: activeChipCounts.synced, variantClass: 'chip-success' },
                                ...(activeChipCounts.failed > 0 ? [{ key: 'failed', label: 'Sync Failed', count: activeChipCounts.failed, variantClass: 'chip-danger' }] : []),
                            ].map(filter => (
                                <button
                                    key={filter.key}
                                    type="button"
                                    className={`foms-filter-chip ${filter.variantClass || ''} ${statusFilter === filter.key ? 'active' : ''}`}
                                    onClick={() => setStatusFilter(filter.key as any)}
                                >
                                    <span>{filter.label}</span>
                                    <span className="foms-filter-chip-count">{filter.count}</span>
                                </button>
                            ))}
                        </div>
                    )}
                </div>

                {/* ── Sync Failure Banner & Bulk Retry Button (When fomsSyncStatus === "Failed") ── */}
                {(activeSubTab === 'active' || activeSubTab === 'completed') && failedCount > 0 && (
                    <div className="foms-sync-failure-banner" role="alert" data-testid="foms-sync-failure-banner" style={{ margin: '0 20px 14px' }}>
                        <div className="foms-sync-failure-content">
                            <AlertTriangle size={20} className="foms-sync-failure-icon" />
                            <div>
                                <strong className="foms-sync-failure-title">
                                    FOMS Endorsement Sync Callback Failed ({failedCount} invoice{failedCount > 1 ? 's' : ''})
                                </strong>
                                <p className="foms-sync-failure-desc">
                                    Client wet-signature receiving endorsement was recorded in STARS, but callback synchronization to FOMS failed. The task remains Completed, but the 30-day payment term in FOMS requires re-synchronization.
                                </p>
                            </div>
                        </div>
                        <button
                            type="button"
                            className="foms-sync-retry-all-btn"
                            onClick={handleRetryAllFailed}
                            disabled={retryingAll}
                            data-testid="retry-sync-to-foms-bulk-btn"
                        >
                            <RefreshCw size={13} className={retryingAll ? 'spin' : ''} />
                            <span>{retryingAll ? 'Retrying Sync...' : 'Retry Sync to FOMS'}</span>
                        </button>
                    </div>
                )}

                {filteredEndorsements.length === 0 ? (
                    <div className="table-card-empty-state">
                        <AlertCircle size={32} style={{ opacity: 0.5, color: 'var(--tt, #6B7280)' }} />
                        <h4 style={{ margin: '8px 0 4px', fontSize: '0.95rem', fontWeight: 600, color: 'var(--tp, #0F172A)' }}>
                            {activeSubTab === 'pending'
                                ? 'No pending invoice endorsements awaiting tasks'
                                : activeSubTab === 'completed'
                                    ? 'No completed endorsements yet'
                                    : 'No invoice endorsement tasks found'}
                        </h4>
                        <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--tt, #6B7280)' }}>
                            {activeSubTab === 'pending'
                                ? 'All finalized invoice endorsements from FOMS have already been converted into operational tasks in STARS.'
                                : activeSubTab === 'completed'
                                    ? 'Endorsements appear here automatically once the signed receiving copy is recorded.'
                                    : 'Try adjusting your search criteria or wait for new finalized invoice endorsement tasks to be pushed from FOMS.'}
                        </p>
                        <button
                            type="button"
                            className="foms-btn-primary"
                            style={{ marginTop: 12 }}
                            onClick={() => {
                                setStatusFilter('all');
                                setSearchQuery('');
                                setActiveSubTab(activeSubTab === 'pending' ? 'active' : 'pending');
                            }}
                        >
                            Switch Subtab
                        </button>
                    </div>
                ) : activeSubTab === 'pending' ? (
                    /* ── Awaiting STARS Task Table View ── */
                    <div className="table-card-wrap">
                        <table className="table-card-data-table foms-table" style={{ width: '100%', minWidth: 950 }}>
                            <thead>
                                <tr>
                                    <th>INVOICE &amp; CLIENT</th>
                                    <th className="foms-invoice-value-col">INVOICE VALUE</th>
                                    <th>BILLING &amp; DUE DATE</th>
                                    <th>DELIVERY LOCATION &amp; CONTACT</th>
                                    <th style={{ textAlign: 'right' }}>ACTION</th>
                                </tr>
                            </thead>
                            <tbody>
                                {paginatedEndorsements.map(item => (
                                    <tr key={item.id} className="foms-table-row">
                                        <td>
                                            <div className="foms-client-cell">
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                                    <span className="foms-invoice-badge">{item.invoiceNumber}</span>
                                                    <button
                                                        type="button"
                                                        className="foms-btn-icon-sm"
                                                        title="Copy Invoice Number"
                                                        onClick={() => handleCopy(item.invoiceNumber, `inv-${item.id}`)}
                                                    >
                                                        {copiedKey === `inv-${item.id}` ? <Check size={12} color="#00A99D" /> : <Copy size={12} />}
                                                    </button>
                                                </div>
                                                <span className="foms-client-name" title={item.clientName}>
                                                    {item.clientName}
                                                </span>
                                                {item.clientContactPerson && (
                                                    <span className="foms-client-id">
                                                        Attn: {item.clientContactPerson}
                                                    </span>
                                                )}
                                            </div>
                                        </td>
                                        <td className="foms-invoice-value-col" data-testid={`endorsement-invoice-value-${item.invoiceNumber}`}>
                                            <div className="foms-amount-val" style={{ color: 'var(--tp, #0F172A)' }}>
                                                {formatCurrency(item.invoiceAmount)}
                                            </div>
                                            {item.invoiceDocumentUrl && (
                                                <InvoicePdfCard compact invoiceNumber={item.invoiceNumber} documentUrl={item.invoiceDocumentUrl} />
                                            )}
                                        </td>
                                        <td>
                                            <div style={{ fontSize: '0.8125rem', fontWeight: 600, color: 'var(--tp, #0F172A)' }}>
                                                Billing Date: {item.billingDate ? new Date(item.billingDate).toLocaleDateString('en-PH', { month: 'short', day: '2-digit', year: 'numeric' }) : '—'}
                                            </div>
                                            <div style={{ fontSize: '0.75rem', color: 'var(--tt, #6B7280)' }}>
                                                {item.calculatedPaymentDueDate ? (
                                                    <span className="foms-term-highlight" data-testid="payment-due-date-preview">
                                                        <Sparkles size={10} /> Payment Due (received+30): {new Date(item.calculatedPaymentDueDate).toLocaleDateString('en-PH', { month: 'short', day: '2-digit', year: 'numeric' })}
                                                    </span>
                                                ) : (
                                                    'Payment Due (received+30): 30 days upon receipt'
                                                )}
                                            </div>
                                            {item.dueDate && (
                                                <div style={{ fontSize: '0.72rem', color: 'var(--tt, #6B7280)', marginTop: 2 }}>
                                                    FOMS Due Date: {new Date(item.dueDate).toLocaleDateString('en-PH', { month: 'short', day: '2-digit', year: 'numeric' })}
                                                </div>
                                            )}
                                        </td>
                                        <td>
                                            <div style={{ fontSize: '0.8125rem', color: 'var(--tp, #0F172A)' }}>
                                                <MapPin size={12} style={{ display: 'inline', verticalAlign: 'middle', marginRight: 4, color: 'var(--teal, #00A99D)' }} />
                                                {item.clientAddress || 'Client Office Address'}
                                            </div>
                                            {item.clientContactNumber && (
                                                <div style={{ fontSize: '0.75rem', color: 'var(--tt, #6B7280)', marginTop: 2 }}>
                                                    <Phone size={11} style={{ display: 'inline', verticalAlign: 'middle', marginRight: 4 }} />
                                                    {item.clientContactNumber}
                                                </div>
                                            )}
                                            {item.clientEmail && (
                                                <div style={{ fontSize: '0.75rem', color: 'var(--tt, #6B7280)', marginTop: 2 }}>
                                                    <Mail size={11} style={{ display: 'inline', verticalAlign: 'middle', marginRight: 4 }} />
                                                    {item.clientEmail}
                                                </div>
                                            )}
                                        </td>
                                        <td style={{ textAlign: 'right' }}>
                                            {(() => {
                                                const isInactive = String((item as any).clientStatus).toLowerCase() === 'inactive' || Boolean((item as any).isInactive);
                                                return (
                                                    <button
                                                        type="button"
                                                        className={`create-task-action-btn ${isInactive ? 'disabled' : ''}`}
                                                        title={isInactive ? 'Client account is inactive in FOMS. Tasks cannot be created for inactive accounts.' : 'Create operational endorsement delivery task in STARS'}
                                                        disabled={isInactive}
                                                        onClick={() => handleCreateStarsTask(item)}
                                                        style={isInactive ? { opacity: 0.5, cursor: 'not-allowed' } : {}}
                                                    >
                                                        <PlusCircle size={14} /> Create Task
                                                    </button>
                                                );
                                            })()}
                                        </td>

                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                ) : (
                    /* ── Active Tasks Table View ── */
                    <div className="table-card-wrap">
                        <table className="table-card-data-table foms-table" style={{ width: '100%', minWidth: 950 }}>
                            <thead>
                                <tr>
                                    <th>INVOICE &amp; CLIENT</th>
                                    <th className="foms-invoice-value-col">INVOICE VALUE</th>
                                    <th>ENDORSEMENT STATUS</th>
                                    <th>ACTUAL RECEIVED &amp; 30-DAY DUE</th>
                                    <th>SIGNED RECEIVING COPY</th>
                                    <th>STARS TASK &amp; COURIER</th>
                                    <th style={{ textAlign: 'right' }}>ACTIONS</th>
                                </tr>
                            </thead>
                            <tbody>
                                {paginatedEndorsements.map(item => {
                                    const isSigned = item.endorsementStatus === 'Endorsed' || item.endorsementStatus === 'Completed' || !!item.actualReceivedDate;

                                    return (
                                        <tr key={item.id} className="foms-table-row">
                                            {/* Invoice & Client */}
                                            <td>
                                                <div className="foms-client-cell">
                                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                                        <span className="foms-invoice-badge">{item.invoiceNumber}</span>
                                                        <button
                                                            type="button"
                                                            className="foms-btn-icon-sm"
                                                            title="Copy Invoice Number"
                                                            onClick={() => handleCopy(item.invoiceNumber, `inv-${item.id}`)}
                                                        >
                                                            {copiedKey === `inv-${item.id}` ? <Check size={12} color="#00A99D" /> : <Copy size={12} />}
                                                        </button>
                                                    </div>
                                                    <span className="foms-client-name" title={item.clientName}>
                                                        {item.clientName}
                                                    </span>
                                                    {item.clientContactPerson && (
                                                        <span className="foms-client-id">
                                                            Attn: {item.clientContactPerson}
                                                        </span>
                                                    )}
                                                    {item.clientAddress && (
                                                        <span style={{ fontSize: '0.72rem', color: 'var(--tt, #6B7280)', display: 'flex', alignItems: 'center', gap: 4, marginTop: 2 }}>
                                                            <MapPin size={10} />
                                                            <span>{item.clientAddress}</span>
                                                        </span>
                                                    )}
                                                    {(item.clientContactNumber || item.clientEmail) && (
                                                        <span style={{ fontSize: '0.72rem', color: 'var(--tt, #6B7280)', display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 1 }}>
                                                            {item.clientContactNumber && (
                                                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                                                                    <Phone size={10} /> {item.clientContactNumber}
                                                                </span>
                                                            )}
                                                            {item.clientEmail && (
                                                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                                                                    <Mail size={10} /> {item.clientEmail}
                                                                </span>
                                                            )}
                                                        </span>
                                                    )}
                                                </div>
                                            </td>

                                            {/* Invoice Value */}
                                            <td className="foms-invoice-value-col">
                                                <div className="foms-amount-val" style={{ color: 'var(--tp, #0F172A)' }}>
                                                    {formatCurrency(item.invoiceAmount)}
                                                </div>
                                                {item.invoiceDocumentUrl && (
                                                    <InvoicePdfCard compact invoiceNumber={item.invoiceNumber} documentUrl={item.invoiceDocumentUrl} />
                                                )}
                                            </td>

                                            {/* Endorsement Status */}
                                            <td>
                                                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                                    <span className={`foms-aging-pill ${item.fomsSyncStatus === 'Failed' ? 'overdue' : isSigned ? 'duesoon' : 'moderate'}`}>
                                                        {item.fomsSyncStatus === 'Failed' ? <AlertCircle size={11} /> : isSigned ? <CheckCircle2 size={11} /> : <Clock size={11} />}
                                                        {item.fomsSyncStatus === 'Failed' ? 'Sync Failed' : isSigned ? 'Endorsed & Signed' : 'Pending Client Sign-off'}
                                                    </span>
                                                    {item.fomsSyncStatus === 'Failed' ? (
                                                        <span className="foms-sync-badge-failed" data-testid="foms-sync-failed-badge">
                                                            <AlertCircle size={11} /> Sync Failed
                                                        </span>
                                                    ) : (
                                                        <span className="foms-sync-tag">
                                                            FOMS Sync: {item.fomsSyncStatus || 'Synced'}
                                                        </span>
                                                    )}
                                                    {item.lastSyncError && (
                                                        <span className="foms-sync-error-hint" title={item.lastSyncError}>
                                                            {item.lastSyncError}
                                                        </span>
                                                    )}
                                                </div>
                                            </td>

                                            {/* Actual Received Date & 30-Day Due */}
                                            <td>
                                                {isSigned && (item.actualReceivedDate || item.calculatedPaymentDueDate) ? (
                                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                                                        {item.actualReceivedDate && (
                                                            <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: '0.8rem', fontWeight: 600, color: 'var(--tp, #0F172A)' }}>
                                                                <Calendar size={12} color="#00A99D" />
                                                                <span>Received: {new Date(item.actualReceivedDate).toLocaleDateString()}</span>
                                                            </div>
                                                        )}
                                                        <div className="foms-term-highlight" data-testid="calculated-payment-due-date">
                                                            <Sparkles size={10} /> 30-Day Due: {item.calculatedPaymentDueDate ? new Date(item.calculatedPaymentDueDate).toLocaleDateString() : (item.actualReceivedDate ? new Date(new Date(item.actualReceivedDate).getTime() + 30 * 86400000).toLocaleDateString() : 'Active')}
                                                        </div>
                                                    </div>
                                                ) : (
                                                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: '0.75rem', color: 'var(--tt, #6B7280)' }}>
                                                        <Clock size={12} /> Awaiting physical receipt
                                                    </div>
                                                )}
                                            </td>

                                            {/* Signed Receiving Copy */}
                                            <td>
                                                {item.signedReceivingCopyUrl ? (
                                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                                                        <a
                                                            href={item.signedReceivingCopyUrl}
                                                            target="_blank"
                                                            rel="noopener noreferrer"
                                                            className="foms-signed-receipt-badge"
                                                            title="View wet-signed receiving copy"
                                                        >
                                                            <FileCheck size={12} color="#059669" />
                                                            <span>Signed Copy</span>
                                                            <ExternalLink size={10} />
                                                        </a>
                                                        {item.deliveryRemarks && (
                                                            <span
                                                                style={{ fontSize: '0.72rem', color: 'var(--tt, #6B7280)', maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'inline-block' }}
                                                                title={item.deliveryRemarks}
                                                            >
                                                                {item.deliveryRemarks}
                                                            </span>
                                                        )}
                                                    </div>
                                                ) : (
                                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                                                        <span style={{ fontSize: '0.72rem', color: 'var(--tt, #94A3B8)', fontStyle: 'italic' }}>
                                                            Not yet endorsed
                                                        </span>
                                                        {item.deliveryRemarks && (
                                                            <span
                                                                style={{ fontSize: '0.72rem', color: 'var(--tt, #6B7280)', maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'inline-block' }}
                                                                title={item.deliveryRemarks}
                                                            >
                                                                {item.deliveryRemarks}
                                                            </span>
                                                        )}
                                                    </div>
                                                )}
                                            </td>

                                            {/* STARS Task & Courier */}
                                            <td>
                                                <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                                                    <span className="foms-task-num-badge">#{item.taskNumber}</span>
                                                    <span style={{ fontSize: '0.75rem', color: 'var(--tp, #0F172A)', fontWeight: 600 }}>
                                                        {item.assignedCoordinatorName || 'Operations Courier'}
                                                    </span>
                                                </div>
                                            </td>

                                            {/* Actions */}
                                            <td style={{ textAlign: 'right' }}>
                                                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, justifyContent: 'flex-end' }}>
                                                    {item.fomsSyncStatus === 'Failed' && (
                                                        <button
                                                            type="button"
                                                            className="foms-btn-retry-sync"
                                                            onClick={() => handleResendCallback(item)}
                                                            disabled={retryingId === item.id}
                                                            title="Retry Sync to FOMS"
                                                            data-testid={`retry-sync-to-foms-btn-${item.invoiceNumber}`}
                                                        >
                                                            <RefreshCw size={12} className={retryingId === item.id ? 'spin' : ''} />
                                                            <span>Retry Sync to FOMS</span>
                                                        </button>
                                                    )}
                                                    <ActionsDropdown
                                                        actions={[
                                                            ...(!isSigned ? [{
                                                                label: 'Record Sign-off',
                                                                icon: <Upload size={13} />,
                                                                onClick: () => {
                                                                    setSigningItem(item);
                                                                    setSignForm({
                                                                        actualReceivedDate: new Date().toISOString().substring(0, 10),
                                                                        signedCopyUrl: item.signedReceivingCopyUrl || '',
                                                                        deliveryRemarks: 'Official receiving copy endorsed with wet signature and stamp.',
                                                                    });
                                                                },
                                                                variant: 'success' as const
                                                            }] : item.fomsSyncStatus === 'Failed' ? [{
                                                                label: 'Retry Sync to FOMS',
                                                                icon: <RefreshCw size={13} />,
                                                                onClick: () => handleResendCallback(item),
                                                                variant: 'danger' as const
                                                            }] : [{
                                                                label: 'Resend to FOMS',
                                                                icon: <Send size={13} />,
                                                                onClick: () => handleResendCallback(item)
                                                            }]),
                                                            ...(item.taskId && onOpenTask ? [{
                                                                label: activeSubTab === 'completed' ? 'View Task' : 'Open Task Details',
                                                                icon: <ExternalLink size={13} />,
                                                                onClick: () => onOpenTask(item.taskId!)
                                                            }] : [])
                                                        ]}
                                                    />
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}

                {/* Pagination Bar */}
                {filteredEndorsements.length > 0 && (
                    <div className="table-card-pagination-bar">
                        <span className="table-card-pagination-info">
                            Showing {Math.min((currentPage - 1) * pageSize + 1, filteredEndorsements.length)} to {Math.min(currentPage * pageSize, filteredEndorsements.length)} of {filteredEndorsements.length} invoices
                        </span>
                        <div className="table-card-pagination-controls">
                            <div className="dt-page-btns" role="group" aria-label="Page navigation">
                                <button
                                    type="button"
                                    className="dt-page-btn dt-page-btn--icon"
                                    disabled={currentPage === 1}
                                    onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                                    aria-label="Previous page"
                                    title="Previous page"
                                >
                                    <ChevronLeft size={14} />
                                </button>
                                <span className="dt-page-btns-inner">
                                    {Array.from({ length: totalPages }, (_, i) => i + 1).map(pageNum => (
                                        <button
                                            key={pageNum}
                                            type="button"
                                            className={`dt-page-btn ${currentPage === pageNum ? 'dt-page-btn--active' : ''}`}
                                            onClick={() => setCurrentPage(pageNum)}
                                            aria-label={`Page ${pageNum}`}
                                            aria-current={currentPage === pageNum ? 'page' : undefined}
                                        >
                                            {pageNum}
                                        </button>
                                    ))}
                                </span>
                                <button
                                    type="button"
                                    className="dt-page-btn dt-page-btn--icon"
                                    disabled={currentPage === totalPages}
                                    onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                                    aria-label="Next page"
                                    title="Next page"
                                >
                                    <ChevronRight size={14} />
                                </button>
                            </div>
                        </div>
                    </div>
                )}
            </div>

            {/* ── Modal: Record Signed Endorsement Copy ── */}
            {signingItem && (
                <FormModal
                    isOpen={!!signingItem}
                    onClose={() => !submittingSign && setSigningItem(null)}
                    title="Record Client Receiving Endorsement"
                    subtitle="Submitting the signed copy and actual received date automatically activates the official 30-day payment term in FOMS."
                    size="lg"
                >
                    <form onSubmit={handleSubmitSignedCopy}>
                        <div className="foms-sim-form-grid">
                            <div className="foms-form-group">
                                <label className="foms-label">Invoice Number</label>
                                <input
                                    type="text"
                                    className="foms-input"
                                    disabled
                                    value={signingItem.invoiceNumber}
                                />
                            </div>

                            <div className="foms-form-group">
                                <label className="foms-label">Client Name</label>
                                <input
                                    type="text"
                                    className="foms-input"
                                    disabled
                                    value={signingItem.clientName}
                                />
                            </div>

                            <div className="foms-form-group">
                                <label className="foms-label">Actual Received Date (Wet Signature Date) *</label>
                                <input
                                    type="date"
                                    className="foms-input"
                                    required
                                    value={signForm.actualReceivedDate}
                                    onChange={e => setSignForm({ ...signForm, actualReceivedDate: e.target.value })}
                                />
                            </div>

                            <div className="foms-form-group">
                                <label className="foms-label">Calculated 30-Day Payment Due Date</label>
                                <div className="foms-calc-due-box">
                                    <Calendar size={13} color="#00A99D" />
                                    <span>
                                        {signForm.actualReceivedDate
                                            ? new Date(new Date(signForm.actualReceivedDate).getTime() + 30 * 86400000).toLocaleDateString('en-US', {
                                                month: 'short',
                                                day: 'numeric',
                                                year: 'numeric',
                                            })
                                            : '—'}
                                    </span>
                                </div>
                            </div>

                            <div className="foms-form-group" style={{ gridColumn: 'span 2' }}>
                                <label className="foms-label" htmlFor="foms-signed-copy-file">
                                    Signed Receiving Copy (Optional if already attached to the task)
                                </label>
                                <ProofFileInput
                                    id="foms-signed-copy-file"
                                    file={signFile}
                                    onChange={setSignFile}
                                    onError={setSignFileError}
                                    progress={signUploadProgress}
                                    disabled={submittingSign}
                                    testId="foms-signed-copy-file-input"
                                />
                                {signFileError && (
                                    <span role="alert" style={{ fontSize: '0.75rem', color: '#dc2626' }}>{signFileError}</span>
                                )}
                                {!signFile && signForm.signedCopyUrl && (
                                    <a href={signForm.signedCopyUrl} target="_blank" rel="noopener noreferrer" style={{ fontSize: '0.75rem' }}>
                                        View current signed copy
                                    </a>
                                )}
                            </div>

                            <div className="foms-form-group" style={{ gridColumn: 'span 2' }}>
                                <label className="foms-label">Delivery Remarks &amp; Receiving Officer Notes</label>
                                <textarea
                                    className="foms-textarea"
                                    rows={2}
                                    value={signForm.deliveryRemarks}
                                    onChange={e => setSignForm({ ...signForm, deliveryRemarks: e.target.value })}
                                />
                            </div>
                        </div>

                        <div className="foms-modal-advice-box risk-ok" style={{ margin: '0 1.5rem 1rem 1.5rem' }}>
                            <Sparkles size={16} style={{ flexShrink: 0 }} />
                            <div style={{ fontSize: '0.8rem', lineHeight: 1.4 }}>
                                <strong>FOMS Integration Callback:</strong> Upon submitting, STARS will notify FOMS at <code>POST /api/integration/stars/invoice-endorsed</code> with the receiving date and signed copy URL to begin the 30-day payment term calculation.
                            </div>
                        </div>

                        <div className="foms-modal-actions">
                            <button
                                type="button"
                                className="fm-btn fm-btn-cancel"
                                onClick={() => setSigningItem(null)}
                                disabled={submittingSign}
                            >
                                Cancel
                            </button>
                            <button
                                type="submit"
                                className="fm-btn fm-btn-primary"
                                disabled={submittingSign}
                            >
                                <FileCheck size={14} />
                                <span>{submittingSign ? 'Transmitting Endorsement...' : 'Confirm Endorsement & Sync to FOMS'}</span>
                            </button>
                        </div>
                    </form>
                </FormModal>
            )}

            {/* Create STARS Task Modal (STARS #75) */}
            {taskModalItem && (
                <FormModal
                    isOpen={!!taskModalItem}
                    onClose={() => !creatingTask && setTaskModalItem(null)}
                    title={`Create STARS Task — ${taskModalItem.invoiceNumber}`}
                    subtitle={`${taskModalItem.clientName} • Assign an active STARS employee to handle invoice endorsement`}
                    size="xl"
                    onSubmit={handleSubmitCreateTask}
                    submitLabel="Create & Link Task"
                    isSubmitting={creatingTask}
                    submitDisabled={creatingTask || !selectedAssigneeId}
                >
                    <div className="mgr-modal-hierarchy fm-two-col">
                        <div className="fm-col">
                            <div className="fm-section fm-section-card">
                                <h5 className="fm-section-title">Task Information</h5>
                                <div className="fm-field">
                                    <label htmlFor="endorse-task-title" className="fm-label">Task Title</label>
                                    <input
                                        id="endorse-task-title"
                                        className="fm-input"
                                        type="text"
                                        value={taskTitle}
                                        onChange={(e) => setTaskTitle(e.target.value)}
                                        required
                                    />
                                </div>
                                <div className="fm-field" style={{ marginBottom: 0 }}>
                                    <label htmlFor="endorse-task-description" className="fm-label">Description</label>
                                    <textarea
                                        id="endorse-task-description"
                                        className="fm-input"
                                        rows={3}
                                        value={taskDescription}
                                        onChange={(e) => setTaskDescription(e.target.value)}
                                        required
                                    />
                                </div>
                            </div>

                            {/* ── FOMS Endorsement Details Card (structured like Require Delivery via DMS) ── */}
                            <div
                                className="fm-section fm-section-card"
                                style={{
                                    border: includeEndorsementDetails ? '1.5px solid var(--primary, #0284c7)' : '1px solid var(--border, #e2e8f0)',
                                    background: includeEndorsementDetails ? 'rgba(2, 132, 199, 0.03)' : 'var(--s1, #F7F9FF)',
                                }}
                            >
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 6 }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: 13, color: 'var(--text-primary)' }}>
                                        <FileCheck size={15} color="var(--primary, #0284c7)" />
                                        <span>FOMS Endorsement Details</span>
                                    </div>
                                    <span style={{ fontSize: 10, background: 'rgba(2,132,199,0.1)', color: '#0284c7', padding: '2px 6px', borderRadius: 4, fontWeight: 600 }}>
                                        Synced from FOMS
                                    </span>
                                </div>

                                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontWeight: 600, fontSize: 12.5, color: 'var(--text-primary)', margin: '0 0 4px 0' }}>
                                    <input
                                        type="checkbox"
                                        checked={includeEndorsementDetails}
                                        onChange={(e) => setIncludeEndorsementDetails(e.target.checked)}
                                    />
                                    <span>Include Endorsement Details from FOMS (Auto-Sync to FOMS)</span>
                                </label>
                                <p style={{ margin: '0 0 10px 24px', fontSize: 11, color: 'var(--text-secondary)' }}>
                                    Pre-filled invoice, billing, and client receiving details synced from the FOMS team.
                                </p>

                                {includeEndorsementDetails && (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                                            <div className="fm-field" style={{ margin: 0 }}>
                                                <label className="fm-label" style={{ fontSize: 11 }}>Invoice Number</label>
                                                <input
                                                    className="fm-input"
                                                    value={taskModalItem.invoiceNumber}
                                                    readOnly
                                                    style={{ fontSize: 12, background: '#f8fafc', fontWeight: 600 }}
                                                />
                                            </div>
                                            <div className="fm-field" style={{ margin: 0 }}>
                                                <label className="fm-label" style={{ fontSize: 11 }}>Invoice Amount</label>
                                                <input
                                                    className="fm-input"
                                                    value={endorsementDetails.amount}
                                                    onChange={(e) => setEndorsementDetails(prev => ({ ...prev, amount: e.target.value }))}
                                                    style={{ fontSize: 12, background: '#fff' }}
                                                />
                                            </div>
                                        </div>

                                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                                            <div className="fm-field" style={{ margin: 0 }}>
                                                <label className="fm-label" style={{ fontSize: 11 }}>Client Name</label>
                                                <input
                                                    className="fm-input"
                                                    value={taskModalItem.clientName}
                                                    readOnly
                                                    style={{ fontSize: 12, background: '#f8fafc' }}
                                                />
                                            </div>
                                            <div className="fm-field" style={{ margin: 0 }}>
                                                <label className="fm-label" style={{ fontSize: 11 }}>Billing Date</label>
                                                <input
                                                    type="date"
                                                    className="fm-input"
                                                    value={endorsementDetails.billingDate}
                                                    onChange={(e) => setEndorsementDetails(prev => ({ ...prev, billingDate: e.target.value }))}
                                                    style={{ fontSize: 12, background: '#fff' }}
                                                />
                                            </div>
                                        </div>

                                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                                            <div className="fm-field" style={{ margin: 0 }}>
                                                <label className="fm-label" style={{ fontSize: 11 }}>Due Date</label>
                                                <input
                                                    type="date"
                                                    className="fm-input"
                                                    value={endorsementDetails.dueDate}
                                                    onChange={(e) => setEndorsementDetails(prev => ({ ...prev, dueDate: e.target.value }))}
                                                    style={{ fontSize: 12, background: '#fff' }}
                                                />
                                            </div>
                                            <div className="fm-field" style={{ margin: 0 }}>
                                                <label className="fm-label" style={{ fontSize: 11 }}>Payment Terms</label>
                                                <input
                                                    className="fm-input"
                                                    value={endorsementDetails.dueTerms}
                                                    onChange={(e) => setEndorsementDetails(prev => ({ ...prev, dueTerms: e.target.value }))}
                                                    style={{ fontSize: 12, background: '#fff' }}
                                                />
                                            </div>
                                        </div>

                                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                                            <div className="fm-field" style={{ margin: 0 }}>
                                                <label className="fm-label" style={{ fontSize: 11 }}>Contact Person</label>
                                                <input
                                                    className="fm-input"
                                                    value={endorsementDetails.contactPerson}
                                                    onChange={(e) => setEndorsementDetails(prev => ({ ...prev, contactPerson: e.target.value }))}
                                                    placeholder="Client Finance Representative"
                                                    style={{ fontSize: 12, background: '#fff' }}
                                                />
                                            </div>
                                            <div className="fm-field" style={{ margin: 0 }}>
                                                <label className="fm-label" style={{ fontSize: 11 }}>Contact Number</label>
                                                <input
                                                    className="fm-input"
                                                    value={endorsementDetails.contactNumber}
                                                    onChange={(e) => setEndorsementDetails(prev => ({ ...prev, contactNumber: e.target.value }))}
                                                    placeholder="N/A"
                                                    style={{ fontSize: 12, background: '#fff' }}
                                                />
                                            </div>
                                        </div>

                                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                                            <div className="fm-field" style={{ margin: 0 }}>
                                                <label className="fm-label" style={{ fontSize: 11 }}>Client Email</label>
                                                <input
                                                    className="fm-input"
                                                    value={endorsementDetails.email}
                                                    onChange={(e) => setEndorsementDetails(prev => ({ ...prev, email: e.target.value }))}
                                                    placeholder="N/A"
                                                    style={{ fontSize: 12, background: '#fff' }}
                                                />
                                            </div>
                                            <div className="fm-field" style={{ margin: 0 }}>
                                                <label className="fm-label" style={{ fontSize: 11 }}>Invoice Document</label>
                                                {taskModalItem.invoiceNumber ? (
                                                    <InvoicePdfCard
                                                        invoiceNumber={taskModalItem.invoiceNumber}
                                                        documentUrl={endorsementDetails.documentUrl}
                                                    />
                                                ) : (
                                                    <input
                                                        className="fm-input"
                                                        value="Attached in FOMS"
                                                        readOnly
                                                        tabIndex={-1}
                                                        style={{ fontSize: 12, background: '#f1f5f9' }}
                                                    />
                                                )}
                                            </div>
                                        </div>

                                        <div className="fm-field" style={{ margin: 0 }}>
                                            <label className="fm-label" style={{ fontSize: 11 }}>Client Delivery Address</label>
                                            <textarea
                                                className="fm-input"
                                                rows={2}
                                                value={endorsementDetails.address}
                                                onChange={(e) => setEndorsementDetails(prev => ({ ...prev, address: e.target.value }))}
                                                placeholder="Client Office Address"
                                                style={{ fontSize: 12, background: '#fff' }}
                                            />
                                        </div>

                                        <div className="fm-field" style={{ margin: 0 }}>
                                            <label className="fm-label" style={{ fontSize: 11 }}>Endorsement Remarks / Instructions</label>
                                            <textarea
                                                className="fm-input"
                                                rows={2}
                                                value={endorsementDetails.remarks}
                                                onChange={(e) => setEndorsementDetails(prev => ({ ...prev, remarks: e.target.value }))}
                                                placeholder="Optional receiving/endorsement instructions from FOMS..."
                                                style={{ fontSize: 12, background: '#fff' }}
                                            />
                                        </div>
                                    </div>
                                )}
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
                                    <label htmlFor="endorse-task-assignee" className="fm-label">
                                        Assign to STARS Employee <span style={{ color: '#dc2626' }}>*</span>
                                    </label>
                                    <select
                                        id="endorse-task-assignee"
                                        className="fm-select"
                                        value={selectedAssigneeId}
                                        onChange={(e) => setSelectedAssigneeId(e.target.value)}
                                        required
                                        disabled={loadingUsers}
                                    >
                                        <option value="">
                                            {loadingUsers ? 'Loading active STARS employees...' : '-- Select an active STARS employee --'}
                                        </option>
                                        {filteredAssignableUsers.map((u) => (
                                            <option key={u.id} value={u.id}>
                                                {topRecommendedId === u.id ? '★ Best pick — ' : ''}{u.fullName}{u.role ? ` (${u.role})` : ''}{u.employeeNumber ? ` [${u.employeeNumber}]` : ''}
                                            </option>
                                        ))}
                                    </select>
                                </div>

                                <input
                                    type="text"
                                    className="emp-picker-search"
                                    placeholder="Search employees…"
                                    value={assigneeSearch}
                                    onChange={(e) => setAssigneeSearch(e.target.value)}
                                />

                                {loadingUsers ? (
                                    <div className="emp-picker-empty">Loading active STARS employees...</div>
                                ) : filteredAssignableUsers.length > 0 ? (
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
                                                        name="endorseEmp"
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
                                ) : (
                                    <div className="emp-picker-empty">No eligible employees found matching search.</div>
                                )}
                            </div>

                            <div className="fm-section fm-section-card">
                                <h5 className="fm-section-title">Schedule &amp; Priority</h5>
                                <div className="fm-field-grid">
                                    <div className="fm-field" style={{ marginBottom: 0 }}>
                                        <label htmlFor="endorse-task-priority" className="fm-label">Priority</label>
                                        <select
                                            id="endorse-task-priority"
                                            className="fm-select"
                                            value={taskPriority}
                                            onChange={(e) => setTaskPriority(e.target.value as 'High' | 'Medium' | 'Low')}
                                        >
                                            <option value="High">High</option>
                                            <option value="Medium">Medium</option>
                                            <option value="Low">Low</option>
                                        </select>
                                    </div>
                                    <div className="fm-field" style={{ marginBottom: 0 }}>
                                        <label htmlFor="endorse-task-deadline" className="fm-label">Deadline</label>
                                        <input
                                            id="endorse-task-deadline"
                                            className="fm-input"
                                            type="date"
                                            value={taskDeadline}
                                            onChange={(e) => setTaskDeadline(e.target.value)}
                                            required
                                        />
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                </FormModal>
            )}
        </div>
    );
};

export default FomsEndorsementPanel;
