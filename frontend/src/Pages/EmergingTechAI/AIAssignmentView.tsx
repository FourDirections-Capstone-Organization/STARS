import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
    UserCircle2, Users, Building, Search, CheckCircle2, AlertCircle,
    Loader2, X, Lock, Save, Lightbulb, Activity, Bell, FileText, Calendar,
    Shield, ChevronRight, ChevronLeft, Clock, Briefcase, ExternalLink,
    Brain, TrendingUp, Zap, ChevronDown, ChevronUp, Plus, ArrowRight, Check, Truck,
    FileCheck, Receipt, Building2, Eye, Download
} from 'lucide-react';
import './AIAssignmentView.css';
import api from '../../api';
import { useToast } from '../../components/Toast/Toast';
import { filterHierarchyDepartments } from '../../components/SystemAccessConfigCard/SystemAccessConfigCard';
import FormModal from '../../components/FormModal/FormModal';
import StatusBadge from '../../components/ui/StatusBadge';
import { aiService, SlaRiskResponseDTO, SuitabilityResponseDTO } from '../../services/aiService';
import { suitabilityCache, reRankSuitabilityItems } from '../../services/suitabilityCache';
import { AI_ANALYTICS_ENABLED } from '../../config/features';
import { TaskCreationIntegrationContext } from '../../types/taskCreationIntegration';
import type { FomsClientAccount } from '../../components/ClientManagement/types';
import { getAccountHandlerLabel } from '../../components/ClientManagement/types';
import {
    useAiTextSuggestion,
    AiTextSuggestButton,
    AiTextSuggestPreview,
} from '../../components/AiTextSuggestControl/AiTextSuggestControl';
import {
    resolveEndorsementInvoicePdf,
    type ResolvedInvoicePdf,
} from '../../utils/invoicePdfFallback';

const getLocalMockEmployees = (): AvailableEmployee[] => {
    if (!import.meta.env.DEV) return [];
    const mods = import.meta.glob('../SystemAdmin_Dashboard/localMockEmployees.ts', { eager: true }) as Record<string, { LOCAL_MOCK_EMPLOYEES?: any[] }>;
    const list = mods['../SystemAdmin_Dashboard/localMockEmployees.ts']?.LOCAL_MOCK_EMPLOYEES ?? [];
    return list
        .filter(e => (e.accountStatus || 'Active') === 'Active')
        .map((e, idx) => ({
            employeeId: e.employeeNumber || `mock-emp-${idx + 1}`,
            employeeName: e.employeeName || [e.firstName, e.middleName, e.lastName].filter(Boolean).join(' '),
            employeeNumber: e.employeeNumber || `EMP-${1001 + idx}`,
            role: e.role || 'Staff',
            department: e.departmentName || 'Operations',
            departmentId: e.departmentId || '',
            activeTaskCount: idx % 4,
            availabilityStatus: e.presenceStatus === 'Online' ? 'Available' : 'Available',
            isAvailable: true,
        }));
};

// ─── Types ───────────────────────────────────────────────────────────────

type Priority = 'Urgent' | 'High' | 'Medium' | 'Low';
type TaskStatus = 'Draft' | 'Assigned' | 'Pending' | 'In Progress' | 'Pending Admin Review' | 'Done' | 'Completed' | 'Overdue';
type AssignmentScope = 'SingleEmployee' | 'Team' | 'Department';

interface AvailableEmployee {
    employeeId: string;
    employeeName: string;
    employeeNumber: string;
    role: string;
    department: string;
    departmentId: string;
    teamId?: string;
    teamName?: string;
    activeTaskCount: number;
    availabilityStatus: string;
    isAvailable: boolean;
}

// ─── Duplicate warning types (U-001) ───────────────────────────────────────

interface DuplicateMatchDTO {
    taskId: string;
    title: string;
    status: string;
    similarityPercentage: number;
    createdAt?: string;
    taskNumber?: string | null;
    description?: string | null;
    deadline?: string | null;
    priority?: string | null;
    assigneeName?: string | null;
}

// Optional integration context sent to POST /api/Duplicate/check (Defect #94)
interface DuplicateCheckContext {
    integrationSource?: 'dms_pre_delivery' | 'foms_endorsement' | 'foms_liquidation' | 'foms_collection' | 'foms_client';
    externalReferenceKey?: string;
    dmsOrderId?: number;
    excludeTaskId?: string;
}

const GUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface TeamInfo {
    teamId: string;
    teamName: string;
    memberCount: number;
    memberNames: string[];
    memberIds?: string[];
    isActive: boolean;
    departmentId: string;
    departmentName: string;
}

interface DepartmentInfo {
    departmentId: string;
    name: string;
    code: string;
    isActive: boolean;
    employeeCount: number;
    headEmployeeName: string;
}

interface NotificationPreview {
    userId: string;
    userName: string;
    notificationType: string;
    channel: string;
}

interface AuditLogEntry {
    action: string;
    entityType: string;
    entityId: string;
    details: string;
}

const DEPARTMENTS_MOCK: DepartmentInfo[] = [
    { departmentId: 'dept-001', name: 'Operations', code: 'OPS', isActive: true, employeeCount: 24, headEmployeeName: 'Maria Santos' },
    { departmentId: 'dept-002', name: 'Logistics', code: 'LOG', isActive: true, employeeCount: 18, headEmployeeName: 'Juan dela Cruz' },
    { departmentId: 'dept-003', name: 'IT & Admin', code: 'ITA', isActive: true, employeeCount: 12, headEmployeeName: 'Ana Reyes' },
    { departmentId: 'dept-004', name: 'Inactive Dept', code: 'INA', isActive: false, employeeCount: 0, headEmployeeName: '' },
];

// ─── Helpers ──────────────────────────────────────────────────────────────

const getInitials = (name: string): string => {
    if (!name) return '?';
    const parts = name.trim().split(/\s+/);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return name.slice(0, 2).toUpperCase();
};

const PRIORITY_LEVELS: Priority[] = ['Urgent', 'High', 'Medium', 'Low'];
const PRIORITY_MAP: Record<string, number> = { Urgent: 3, High: 2, Medium: 1, Low: 0 };

const CATEGORIES = [
    'Operations',
    'Logistics',
    'Delivery Operations',
    'Financial Operations',
    'Invoice Endorsement',
    'Collection Follow-up',
    'Delivery',
    'IT & Admin',
    'Customer Service',
    'Maintenance',
    'Other',
];

const formatDateForInput = (d: Date): string => {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export const getPriorityDeadlineRange = (priority: Priority | ''): { min: string; max?: string; maxDate?: Date; helperText: string } => {
    const now = new Date();
    const minStr = formatDateForInput(now);

    if (priority === 'Urgent') {
        const d = new Date(now.getTime() + 24 * 60 * 60 * 1000);
        return {
            min: minStr,
            max: formatDateForInput(d),
            maxDate: d,
            helperText: '🔴 Urgent SLA: Locked to 24 hours from creation.',
        };
    }
    if (priority === 'High') {
        const d = new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000);
        return {
            min: minStr,
            max: formatDateForInput(d),
            maxDate: d,
            helperText: '🟠 High: Deadline must be 1 to 2 days only from current date.',
        };
    }
    if (priority === 'Medium') {
        const d = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
        return {
            min: minStr,
            max: formatDateForInput(d),
            maxDate: d,
            helperText: '🟡 Medium: Deadline must be within 1 week (7 days) from current date.',
        };
    }
    if (priority === 'Low') {
        return {
            min: minStr,
            max: undefined,
            maxDate: undefined,
            helperText: '🟢 Low: Any future date can be selected.',
        };
    }
    return {
        min: minStr,
        max: undefined,
        maxDate: undefined,
        helperText: 'Select a priority to see the allowed deadline range.',
    };
};

export const getQuickPickOptions = (priority: Priority | '') => {
    if (priority === 'High') {
        return [
            { label: '+1 Day (24h)', hours: 24 },
            { label: '+2 Days (48h max)', hours: 48 },
        ];
    }
    if (priority === 'Medium') {
        return [
            { label: '+2 Days', hours: 48 },
            { label: '+3 Days', hours: 72 },
            { label: '+5 Days', hours: 120 },
            { label: '+1 Week (7d max)', hours: 168 },
        ];
    }
    if (priority === 'Low') {
        return [
            { label: '+1 Week', hours: 168 },
            { label: '+2 Weeks', hours: 336 },
            { label: '+1 Month (30d)', hours: 720 },
        ];
    }
    return [];
};

// ─── Component ────────────────────────────────────────────────────────────

interface AIAssignmentViewProps {
    onBack?: () => void;
    onTaskCreated?: () => void;
    initialIntegration?: TaskCreationIntegrationContext | null;
    onClearIntegration?: () => void;
}

const AIAssignmentView: React.FC<AIAssignmentViewProps> = ({
    onBack,
    onTaskCreated,
    initialIntegration = null,
    onClearIntegration,
}) => {
    const { success, error } = useToast();

    // ── Form State ──
    const [step, setStep] = useState<'form' | 'summary' | 'submitted'>('form');
    const [form, setForm] = useState({
        taskTitle: '',
        taskDescription: '',
        dueAt: '',
        priority: '' as Priority | '',
        classification: 0,
        category: '',
        isConfidential: false,
    });

    // Cascading Assignment Selections
    const [selectedDepartmentId, setSelectedDepartmentId] = useState('');
    const [selectedTeamId, setSelectedTeamId] = useState('');
    const [selectedEmployeeId, setSelectedEmployeeId] = useState('');

    const [supportingFiles, setSupportingFiles] = useState<File[]>([]);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [formError, setFormError] = useState('');

    // ── DMS Delivery Integration State ──
    const [enableDelivery, setEnableDelivery] = useState(false);

    const priorityNumber = form.priority === 'Low' ? 0 : form.priority === 'Medium' ? 1 : form.priority === 'High' ? 2 : form.priority === 'Urgent' ? 3 : undefined;
    const aiDescSuggest = useAiTextSuggestion({
        mode: 'description',
        sourceText: form.taskTitle,
        classification: form.classification,
        priority: priorityNumber,
        isDelivery: enableDelivery,
    });
    const aiTitleSuggest = useAiTextSuggestion({
        mode: 'title',
        sourceText: form.taskDescription,
        classification: form.classification,
        priority: priorityNumber,
        isDelivery: enableDelivery,
    });
    const [deliveryForm, setDeliveryForm] = useState({
        recipientName: '',
        recipientContact: '',
        deliveryAddress: '',
        area: '',
        senderAddress: '',
        packageDescription: '',
        courierEmployeeId: '',
        specialInstructions: '',
    });
    const [dmsMeta, setDmsMeta] = useState<{
        dmsOrderId?: string;
        dmsWaybillNo?: string;
        dmsStatus?: string;
        taskType?: string;
        packageType?: string;
        weight?: number | null;
        itemCount?: number | null;
        courierFullName?: string;
        isHistoricalDeadline?: boolean;
        originalExpectedDelivery?: string;
    } | null>(null);

    // ── FOMS Endorsement Integration State ──
    const [includeEndorsementDetails, setIncludeEndorsementDetails] = useState(true);
    const [showInvoicePdfPreview, setShowInvoicePdfPreview] = useState(false);
    const [resolvedInvoicePdf, setResolvedInvoicePdf] = useState<ResolvedInvoicePdf | null>(null);
    const [loadingInvoicePdf, setLoadingInvoicePdf] = useState(false);
    const resolvedInvoicePdfRef = useRef<ResolvedInvoicePdf | null>(null);
    const [endorsementDetails, setEndorsementDetails] = useState({
        invoiceNumber: '',
        clientName: '',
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

    useEffect(() => {
        // Reset cached blob URL when endorsement document changes
        if (resolvedInvoicePdfRef.current) {
            URL.revokeObjectURL(resolvedInvoicePdfRef.current.blobUrl);
            resolvedInvoicePdfRef.current = null;
        }
        setResolvedInvoicePdf(null);
        setShowInvoicePdfPreview(false);
    }, [endorsementDetails.documentUrl, endorsementDetails.invoiceNumber]);

    useEffect(() => {
        return () => {
            if (resolvedInvoicePdfRef.current) {
                URL.revokeObjectURL(resolvedInvoicePdfRef.current.blobUrl);
                resolvedInvoicePdfRef.current = null;
            }
        };
    }, []);

    const ensureResolvedInvoicePdf = useCallback(async (): Promise<ResolvedInvoicePdf> => {
        if (resolvedInvoicePdfRef.current) return resolvedInvoicePdfRef.current;
        setLoadingInvoicePdf(true);
        try {
            const pdf = await resolveEndorsementInvoicePdf({
                ...endorsementDetails,
                paymentTerms: endorsementDetails.dueTerms,
            });
            resolvedInvoicePdfRef.current = pdf;
            setResolvedInvoicePdf(pdf);
            return pdf;
        } finally {
            setLoadingInvoicePdf(false);
        }
    }, [endorsementDetails]);

    const handleToggleInvoicePdfPreview = useCallback(async () => {
        if (showInvoicePdfPreview) {
            setShowInvoicePdfPreview(false);
            return;
        }
        setShowInvoicePdfPreview(true);
        await ensureResolvedInvoicePdf();
    }, [showInvoicePdfPreview, ensureResolvedInvoicePdf]);

    const handleDownloadInvoicePdf = useCallback(async () => {
        try {
            const pdf = await ensureResolvedInvoicePdf();
            const link = document.createElement('a');
            link.href = pdf.blobUrl;
            link.download = pdf.filename;
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
            if (pdf.source === 'fallback') {
                success('Invoice PDF unavailable in FOMS storage — downloaded generated summary PDF.');
            }
        } catch {
            error('Failed to prepare invoice PDF for download.');
        }
    }, [ensureResolvedInvoicePdf, success, error]);

    // ── FOMS Liquidation Integration State ──
    const [liquidationMeta, setLiquidationMeta] = useState<{
        requestId: string;
        requesterLabel: string;
        liquidationStatus: string;
        totalLiquidatedFormatted: string;
        leftoverCashFormatted: string;
        reimbursementDueFormatted: string;
        correctionReason: string;
        purpose: string;
        expenseSummary: string;
        supportingNotes: string;
    } | null>(null);

    // ── FOMS Collection Integration State ──
    const [collectionMeta, setCollectionMeta] = useState<{
        invoiceNumber: string;
        amountDueFormatted: string;
        agingDisplay: string;
        dueDate: string;
        clientAccount: string;
        contactDisplay: string;
        email: string;
        address: string;
        remarks: string;
    } | null>(null);

    // ── FOMS Client Integration State ──
    const [fomsClients, setFomsClients] = useState<FomsClientAccount[]>([]);
    const [selectedClientId, setSelectedClientId] = useState<string>('');
    const selectedFomsClient = useMemo(() => {
        if (initialIntegration?.source !== 'foms_client') return null;
        return fomsClients.find(c => c.clientAccountId === selectedClientId) ||
            (initialIntegration.client.clientAccountId === selectedClientId ? initialIntegration.client : null);
    }, [fomsClients, selectedClientId, initialIntegration]);
    const isSelectedFomsClientInactive = useMemo(() => {
        if (!selectedFomsClient) return false;
        return String(selectedFomsClient.status).toLowerCase() === 'inactive';
    }, [selectedFomsClient]);

    // ── Data State ──
    const [employees, setEmployees] = useState<AvailableEmployee[]>([]);
    const [departments, setDepartments] = useState<DepartmentInfo[]>(DEPARTMENTS_MOCK);
    const [teams, setTeams] = useState<TeamInfo[]>([]);
    const [loadingTeams, setLoadingTeams] = useState(false);
    const [loadingEmployees, setLoadingEmployees] = useState(false);
    const [loadingDepartments, setLoadingDepartments] = useState(false);
    const [employeeSearch, setEmployeeSearch] = useState('');
    const [submitting, setSubmitting] = useState(false);

    // ── Duplicate task warning (U-001) ────────────────────────────────────────
    const [duplicateWarnings, setDuplicateWarnings] = useState<DuplicateMatchDTO[]>([]);
    const [pendingPayload, setPendingPayload] = useState<any>(null);
    const [aiEnabled, setAiEnabled] = useState(false);

    // AI & Analytics is disabled for the meantime — force the AI assistance off.
    useEffect(() => {
        if (!AI_ANALYTICS_ENABLED) setAiEnabled(false);
    }, []);

    // ── Sync external DMS / FOMS integration context into Create Task page ──
    useEffect(() => {
        if (!initialIntegration) {
            setDmsMeta(null);
            setLiquidationMeta(null);
            setCollectionMeta(null);
            return;
        }

        if (initialIntegration.source === 'foms_collection') {
            const item = initialIntegration.item;
            const amountStr = item.amountDue
                ? `₱${Number(item.amountDue).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                : '₱0.00';
            const dueDateOnly = item.dueDate
                ? (item.dueDate.includes('T') ? item.dueDate.split('T')[0] : item.dueDate.substring(0, 10))
                : 'N/A';
            const agingDisplay = `${item.agingStatus || '1-30'} (${item.daysOverdue ?? 0} days overdue)`;
            const clientAccount = `${item.clientAccountId} (${item.clientName})`;
            const contactDisplay = `${item.clientContactPerson || 'N/A'}${item.clientContactNumber ? ` (${item.clientContactNumber})` : ''}`;
            const email = item.clientEmail || 'N/A';
            const address = item.clientAddress || 'N/A';
            const remarks = item.remarks || 'Overdue invoice follow-up';
            const effectiveDue = formatDateForInput(new Date(Date.now() + 3 * 86400000));
            const isUrgent = Number(item.daysOverdue || 0) >= 30 || item.priorityLevel === 'Urgent';

            setStep('form');
            setFormError('');
            setErrors({});
            setEnableDelivery(false);
            setDmsMeta(null);
            setForm({
                taskTitle: `[Collection Follow-up] Invoice ${item.invoiceNumber} - ${item.clientName}`,
                taskDescription: `Manual collection follow-up review from FOMS overdue invoice ${item.invoiceNumber} (${item.clientName}).`,
                dueAt: effectiveDue,
                priority: isUrgent ? 'Urgent' : 'High',
                classification: 1,
                category: 'Financial Operations',
                isConfidential: false,
            });
            setIncludeEndorsementDetails(false);
            setLiquidationMeta(null);
            setCollectionMeta({
                invoiceNumber: item.invoiceNumber,
                amountDueFormatted: amountStr,
                agingDisplay,
                dueDate: dueDateOnly,
                clientAccount,
                contactDisplay,
                email,
                address,
                remarks,
            });
            return;
        }

        setCollectionMeta(null);

        setStep('form');
        setFormError('');
        setErrors({});

        if (initialIntegration.source === 'dms_pre_delivery') {
            const order = initialIntegration.order;
            let dmsDeadline = '';
            let isHistoricalDeadline = false;
            let originalExpectedDelivery = '';
            const rawDate = (order as any).expectedDeliveryDate || order.expectedDelivery;
            const normPriority: Priority = ['Urgent', 'High', 'Medium', 'Low'].includes(order.priority)
                ? (order.priority as Priority)
                : 'Medium';

            if (rawDate) {
                const parsed = new Date(rawDate);
                if (!isNaN(parsed.getTime())) {
                    const pad = (n: number) => String(n).padStart(2, '0');
                    const isDateOnly = typeof rawDate === 'string' && (!rawDate.includes('T') || /^(\d{4})-(\d{2})-(\d{2})(?:[T\s]00:00(?::00(?:\.000)?)?(?:Z|[+-]00:?00)?)?$/.test(rawDate.trim()));
                    originalExpectedDelivery = isDateOnly
                        ? `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}T00:00`
                        : formatDateForInput(parsed);
                    const now = new Date();
                    if (parsed.getTime() <= now.getTime()) {
                        isHistoricalDeadline = true;
                        const hours = normPriority === 'Urgent' ? 24 : normPriority === 'High' ? 48 : normPriority === 'Medium' ? 72 : 168;
                        dmsDeadline = formatDateForInput(new Date(now.getTime() + hours * 3600000));
                    } else {
                        dmsDeadline = originalExpectedDelivery;
                    }
                }
            }
            if (!dmsDeadline) {
                const hours = normPriority === 'Urgent' ? 24 : normPriority === 'High' ? 48 : normPriority === 'Medium' ? 72 : 168;
                dmsDeadline = formatDateForInput(new Date(Date.now() + hours * 3600000));
            }

            const sanitizeCourier = (val?: string | null) => {
                const t = (val || '').trim();
                return /^unassigned$/i.test(t) ? '' : t;
            };
            const courierIdVal = sanitizeCourier(order.driverEmployeeId);
            const courierFullName = sanitizeCourier((order as any).driverName) || sanitizeCourier((order as any).courierFullName);

            setForm({
                taskTitle: `[Pre-Delivery] Delivery to ${order.recipientName} - Waybill ${order.waybillNo}`,
                taskDescription: `Pre-delivery operational validation for DMS Waybill ${order.waybillNo}.\nRecipient: ${order.recipientName} (${order.recipientContact})\nAddress: ${order.recipientAddress}, ${order.area}\nPackage: ${order.packageDescription}\nSpecial Instructions: ${order.specialInstructions || 'N/A'}${isHistoricalDeadline ? `\n\n[Note: Original DMS expected delivery (${originalExpectedDelivery}) was in the past and has been automatically adjusted to a valid future SLA deadline.]` : ''}`,
                dueAt: dmsDeadline,
                priority: normPriority,
                classification: 0,
                category: 'Delivery Operations',
                isConfidential: false,
            });
            setEnableDelivery(true);
            setDeliveryForm({
                recipientName: order.recipientName || '',
                recipientContact: order.recipientContact || '',
                deliveryAddress: order.recipientAddress || '',
                area: order.area || '',
                senderAddress: order.senderAddress || 'STARS Operations Office',
                packageDescription: order.packageDescription || '',
                courierEmployeeId: courierIdVal,
                specialInstructions: order.specialInstructions || '',
            });
            setDmsMeta({
                dmsOrderId: order.orderId,
                dmsWaybillNo: order.waybillNo,
                dmsStatus: order.status,
                taskType: order.taskType,
                packageType: order.packageType,
                weight: order.weight,
                itemCount: order.itemCount,
                courierFullName,
                isHistoricalDeadline,
                originalExpectedDelivery,
            });
            setLiquidationMeta(null);
            return;
        }

        // All FOMS integrations keep DMS delivery disabled so DMS & FOMS stay strictly separate
        setEnableDelivery(false);
        setDmsMeta(null);

        if (initialIntegration.source === 'foms_endorsement') {
            const item = initialIntegration.item;
            const amountStr = item.invoiceAmount
                ? `₱${item.invoiceAmount.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                : '₱0.00';
            const rawDeadline = item.dueDate || new Date(Date.now() + 30 * 86400000).toISOString();
            const parsedDue = new Date(rawDeadline);
            const now = new Date();
            const effectiveDue = !isNaN(parsedDue.getTime()) && parsedDue.getTime() > now.getTime()
                ? formatDateForInput(parsedDue)
                : formatDateForInput(new Date(Date.now() + 48 * 3600000));
            const billingDateOnly = item.billingDate
                ? (item.billingDate.includes('T') ? item.billingDate.split('T')[0] : item.billingDate.substring(0, 10))
                : '';
            const dueDateOnly = item.dueDate
                ? (item.dueDate.includes('T') ? item.dueDate.split('T')[0] : item.dueDate.substring(0, 10))
                : '';

            setForm({
                taskTitle: `[FOMS Endorsement] Invoice ${item.invoiceNumber} - ${item.clientName}`,
                taskDescription: `Deliver finalized invoice ${item.invoiceNumber} to client ${item.clientName} for official receiving endorsement and wet signature.`,
                dueAt: effectiveDue,
                priority: 'High',
                classification: 0,
                category: 'Financial Operations',
                isConfidential: false,
            });
            setIncludeEndorsementDetails(true);
            setEndorsementDetails({
                invoiceNumber: item.invoiceNumber,
                clientName: item.clientName,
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
            setLiquidationMeta(null);
            return;
        }

        if (initialIntegration.source === 'foms_liquidation') {
            const item = initialIntegration.item;
            const fmtPhp = (v?: number | null) =>
                v !== null && v !== undefined && !isNaN(Number(v))
                    ? `₱${Number(v).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                    : '₱0.00';
            const voucherRef = item.voucherReference || item.deliveryReference || item.requestId || 'N/A';
            const totalLiq = fmtPhp(item.amount);
            const leftover = fmtPhp(item.leftoverCashReturned ?? 0);
            const reimb = fmtPhp(item.reimbursementDue ?? 0);
            const purpose = item.purpose || 'Operational Liquidation';
            const expenseSummary = item.expenseSummary || 'See attached FOMS liquidation breakdown';
            const supportingNotes = item.supportingNotes || item.resolutionRemarks || item.correctionReason || 'N/A';

            const isUrgentLiq = (item.liquidationStatus || '').toLowerCase().includes('reject') || item.priorityLevel === 'Urgent';
            const normPriority: Priority = isUrgentLiq
                ? 'Urgent'
                : (['High', 'Medium', 'Low'].includes(item.priorityLevel || '') ? (item.priorityLevel as Priority) : 'High');

            let dueAtVal = '';
            if (item.dueDate) {
                const pd = new Date(item.dueDate);
                if (!isNaN(pd.getTime()) && pd.getTime() > Date.now()) {
                    dueAtVal = formatDateForInput(pd);
                }
            }
            if (!dueAtVal) {
                const hours = normPriority === 'Urgent' ? 24 : 48;
                dueAtVal = formatDateForInput(new Date(Date.now() + hours * 3600000));
            }

            setForm({
                taskTitle: `[Liquidation Correction] ${item.requestId} - ${item.requester}`,
                taskDescription:
                    `Automated liquidation correction routed from FOMS.\n` +
                    `Request ID: ${item.requestId}\n` +
                    `Voucher / Trip Reference: ${voucherRef}\n` +
                    (item.liquidationId ? `Liquidation ID: ${item.liquidationId}\n` : '') +
                    `Requester: ${item.requester}${item.requesterEmployeeId ? ` (${item.requesterEmployeeId})` : ''}\n` +
                    (item.deliveryReference ? `Delivery/Trip Reference: ${item.deliveryReference}\n` : '') +
                    `Status: ${item.liquidationStatus}\n` +
                    `Correction Reason: ${item.correctionReason}\n` +
                    `Total Liquidated Amount: ${totalLiq}\n` +
                    `Leftover Cash Returned: ${leftover}\n` +
                    `Reimbursement Due: ${reimb}\n` +
                    `Purpose: ${purpose}\n` +
                    `Expense Summary: ${expenseSummary}\n` +
                    `Due Date: ${item.dueDate ? item.dueDate.substring(0, 10) : 'N/A'}\n` +
                    `Supporting Notes / Receipt Remarks: ${supportingNotes}`,
                dueAt: dueAtVal,
                priority: normPriority,
                classification: 1,
                category: 'Financial Operations',
                isConfidential: false,
            });
            setLiquidationMeta({
                requestId: item.requestId,
                requesterLabel: `${item.requester}${item.requesterEmployeeId ? ` (${item.requesterEmployeeId})` : ''}`,
                liquidationStatus: item.liquidationStatus,
                totalLiquidatedFormatted: totalLiq,
                leftoverCashFormatted: leftover,
                reimbursementDueFormatted: reimb,
                correctionReason: item.correctionReason || '—',
                purpose,
                expenseSummary,
                supportingNotes,
            });
            return;
        }

        if (initialIntegration.source === 'foms_client') {
            const client = initialIntegration.client;
            const list = initialIntegration.availableClients && initialIntegration.availableClients.length > 0
                ? initialIntegration.availableClients
                : [client];
            setFomsClients(list);
            setSelectedClientId(client.clientAccountId);
            setForm({
                taskTitle: `[Invoice Endorsement] ${client.clientName}`,
                taskDescription: '',
                dueAt: formatDateForInput(new Date(Date.now() + 72 * 3600000)),
                priority: 'Medium',
                classification: 0,
                category: 'Invoice Endorsement',
                isConfidential: false,
            });
            setLiquidationMeta(null);

            if (!initialIntegration.availableClients || initialIntegration.availableClients.length === 0) {
                api.get('/api/foms-integration/clients')
                    .then(res => {
                        const data = res.data?.data || res.data || [];
                        if (Array.isArray(data) && data.length > 0) setFomsClients(data);
                    })
                    .catch(() => { });
            }
        }
    }, [initialIntegration]);

    // ── Validation & Summary State ──
    const [validationResult, setValidationResult] = useState<{
        destinationValid: boolean;
        employeeAvailable: boolean;
        message: string;
    } | null>(null);
    const [notificationsPreview, setNotificationsPreview] = useState<NotificationPreview[]>([]);
    const [auditLogPreview, setAuditLogPreview] = useState<AuditLogEntry | null>(null);

    const isUrgent = form.priority === 'Urgent';
    const slaLocked = isUrgent;

    // ── AI State ──
    interface AiSuitabilityScoreInfo {
        score: number;
        workload: number;
        rank?: number;
        rationale?: string;
    }
    const [aiScores, setAiScores] = useState<Record<string, AiSuitabilityScoreInfo>>({});
    const [aiLoading, setAiLoading] = useState(false);
    const [aiError, setAiError] = useState('');
    const [aiSlaRisk, setAiSlaRisk] = useState<SlaRiskResponseDTO | null>(null);
    const [aiExplainedEmp, setAiExplainedEmp] = useState<string | null>(null);
    const [aiExplanations, setAiExplanations] = useState<Record<string, string>>({});

    // ── Fetch Data ──
    const fetchEmployees = useCallback(async () => {
        try {
            const res = await api.get('/api/Task/assignable-users?pageNumber=1&pageSize=100');
            const json = res.data;
            const list: any[] = json.isSuccess && Array.isArray(json.data?.items)
                ? json.data.items
                : json.isSuccess && Array.isArray(json.data)
                    ? json.data
                    : [];
            const mapped: AvailableEmployee[] = list.map((emp: any) => ({
                employeeId: emp.userId ?? emp.UserId ?? emp.id ?? emp.accountId ?? '',
                employeeName: emp.fullName ?? emp.FullName ?? emp.employeeName ?? '',
                employeeNumber: emp.employeeNumber ?? '',
                role: emp.role ?? emp.Role ?? '',
                department: emp.department ?? emp.Department ?? '',
                departmentId: emp.departmentId ?? '',
                teamId: emp.teamId ?? emp.TeamId ?? '',
                teamName: emp.teamName ?? emp.TeamName ?? emp.team ?? '',
                activeTaskCount: typeof emp.workload === 'number' ? emp.workload : 0,
                availabilityStatus: emp.availabilityStatus ?? emp.AvailabilityStatus ?? 'Active',
                isAvailable: emp.isAvailable ?? emp.IsAvailable ?? true,
            }));
            const valid = mapped.filter(e => e.employeeName);
            setEmployees(valid.length > 0 ? valid : getLocalMockEmployees());
        } catch {
            console.warn('[AIAssignment] Failed to fetch employees, using local mock fallback');
            setEmployees(getLocalMockEmployees());
        }
    }, []);

    // Initial fetch + polling for real-time availability updates
    useEffect(() => {
        const initialFetch = async () => {
            setLoadingEmployees(true);
            try {
                await fetchEmployees();
            } finally {
                setLoadingEmployees(false);
            }
        };
        initialFetch();
        const interval = setInterval(fetchEmployees, 20000);
        return () => clearInterval(interval);
    }, [fetchEmployees]);

    useEffect(() => {
        const fetchDepartments = async () => {
            setLoadingDepartments(true);
            try {
                const res = await api.get('/api/Department');
                const json = res.data;
                if (json.isSuccess && json.data?.items) {
                    const mapped: DepartmentInfo[] = json.data.items.map((d: any) => ({
                        departmentId: d.id ?? d.departmentId,
                        name: d.name ?? d.departmentName,
                        code: d.code ?? '',
                        isActive: d.isActive ?? d.status === 'Active',
                        employeeCount: d.userCount ?? d.employeeCount ?? 0,
                        headEmployeeName: d.headEmployeeName ?? '',
                    }));
                    setDepartments(mapped.length > 0 ? mapped : DEPARTMENTS_MOCK);
                } else {
                    setDepartments(DEPARTMENTS_MOCK);
                }
            } catch {
                console.warn('[AIAssignment] Failed to fetch departments, using mock');
                setDepartments(DEPARTMENTS_MOCK);
            } finally {
                setLoadingDepartments(false);
            }
        };

        fetchDepartments();
    }, []);

    // ── Fetch real teams (from Team Management) ──
    useEffect(() => {
        const fetchTeams = async () => {
            setLoadingTeams(true);
            try {
                const res = await api.get('/api/Team?pageNumber=1&pageSize=100');
                const json = res.data;
                if (json.isSuccess && json.data?.items) {
                    const mapped: TeamInfo[] = json.data.items.map((t: any) => ({
                        teamId: t.id ?? t.teamId,
                        teamName: t.name ?? t.teamName,
                        memberCount: t.memberCount ?? t.members?.length ?? 0,
                        memberNames: (t.members ?? []).map((m: any) => m.fullName ?? m.employeeName ?? m.name ?? ''),
                        memberIds: (t.members ?? []).map((m: any) => m.userId ?? m.id ?? m.accountId ?? m.employeeId ?? ''),
                        isActive: t.isActive ?? true,
                        departmentId: t.departmentId ?? t.department?.id ?? '',
                        departmentName: t.departmentName ?? t.department?.name ?? '',
                    }));
                    setTeams(mapped.filter(t => t.isActive));
                } else {
                    setTeams([]);
                }
            } catch {
                console.warn('[AIAssignment] Failed to fetch teams');
                setTeams([]);
            } finally {
                setLoadingTeams(false);
            }
        };

        fetchTeams();
    }, []);

    // ── On-demand AI suitability evaluation with anti-spam caching ──
    const handleEvaluateSuitability = useCallback(async () => {
        if (aiLoading) return;

        const classification = form.classification >= 0 ? form.classification : 0;
        const deptId = selectedDepartmentId || '';

        const cacheKey = suitabilityCache.generateKey({
            departmentId: deptId || undefined,
            classification,
        });

        // Anti-spam cache check: reuse cached results without refetching
        const cached = suitabilityCache.get(cacheKey);
        if (cached && cached.items.length > 0) {
            const scores: Record<string, AiSuitabilityScoreInfo> = {};
            cached.items.forEach(item => {
                scores[item.employeeId] = {
                    score: item.suitabilityScore,
                    workload: item.workload,
                    rank: item.rank,
                    rationale: item.rationale,
                };
            });
            setAiScores(scores);
            setAiEnabled(true);
            setAiError('');
            return;
        }

        setAiLoading(true);
        setAiError('');

        try {
            if (deptId) {
                const res = await aiService.getSuitabilityPreview(deptId, classification, 1, 50);
                const json = res.data;
                if (json.isSuccess && json.data?.items) {
                    const items = reRankSuitabilityItems(json.data.items);
                    suitabilityCache.set(cacheKey, items);
                    const scores: Record<string, AiSuitabilityScoreInfo> = {};
                    items.forEach(item => {
                        scores[item.employeeId] = {
                            score: item.suitabilityScore,
                            workload: item.workload,
                            rank: item.rank,
                            rationale: item.rationale,
                        };
                    });
                    setAiScores(scores);
                    setAiEnabled(true);
                    setAiError('');
                } else {
                    setAiError('AI recommendation temporarily unavailable.');
                }
            } else {
                let allItems: SuitabilityResponseDTO[] = [];
                let anyFailed = false;

                // Try company-wide unified preview first
                try {
                    const companyRes = await aiService.getSuitabilityPreview(undefined, classification, 1, 100);
                    if (companyRes.data?.isSuccess && companyRes.data?.data?.items && companyRes.data.data.items.length > 0) {
                        allItems = companyRes.data.data.items;
                    }
                } catch {
                    // Fall back to per-department querying if unified preview is unavailable
                }

                if (allItems.length === 0) {
                    const deptIds = [...new Set(employees.filter(e => e.isAvailable).map(e => e.departmentId).filter(Boolean))];
                    if (deptIds.length === 0) {
                        setAiLoading(false);
                        return;
                    }

                    const results = await Promise.allSettled(
                        deptIds.map(dId => aiService.getSuitabilityPreview(dId, classification, 1, 50))
                    );

                    results.forEach(r => {
                        if (r.status === 'fulfilled' && r.value.data?.isSuccess && r.value.data.data?.items) {
                            allItems.push(...r.value.data.data.items);
                        } else {
                            anyFailed = true;
                        }
                    });
                }

                if (allItems.length > 0) {
                    // Apply global re-ranking across all candidates to guarantee unique 1..N ranks with single #1
                    const rankedItems = reRankSuitabilityItems(allItems);
                    suitabilityCache.set(cacheKey, rankedItems);

                    const scores: Record<string, AiSuitabilityScoreInfo> = {};
                    rankedItems.forEach(item => {
                        scores[item.employeeId] = {
                            score: item.suitabilityScore,
                            workload: item.workload,
                            rank: item.rank,
                            rationale: item.rationale,
                        };
                    });

                    setAiScores(scores);
                    setAiEnabled(true);
                    setAiError(anyFailed ? 'Some AI recommendations unavailable. Results may be incomplete.' : '');
                } else {
                    setAiError('AI recommendation temporarily unavailable.');
                }
            }

            if (isUrgent) {
                setAiSlaRisk({ taskId: '', riskLevel: 'Medium', confidenceScore: 0.6, keyFactors: ['Urgent priority task'] });
            } else {
                setAiSlaRisk({ taskId: '', riskLevel: 'Low', confidenceScore: 0.8, keyFactors: ['Non-urgent priority'] });
            }
        } catch {
            setAiError('AI recommendation temporarily unavailable.');
        } finally {
            setAiLoading(false);
        }
    }, [aiLoading, form.classification, selectedDepartmentId, employees, isUrgent]);

    // ── Derived Data ──
    const availableTeamsForDept = useMemo(() => {
        if (!selectedDepartmentId) return teams;
        const selectedD = departments.find(d => d.departmentId === selectedDepartmentId);
        return teams.filter(t => t.departmentId === selectedDepartmentId || (selectedD && t.departmentName?.toLowerCase() === selectedD.name.toLowerCase()));
    }, [teams, selectedDepartmentId, departments]);

    const filteredEmployees = useMemo(() => {
        let list = employees.filter(e => e.isAvailable);
        if (selectedDepartmentId) {
            const selectedD = departments.find(d => d.departmentId === selectedDepartmentId);
            list = list.filter(e => e.departmentId === selectedDepartmentId || (selectedD && e.department?.toLowerCase() === selectedD.name.toLowerCase()));
        }
        if (selectedTeamId) {
            const selectedT = teams.find(t => t.teamId === selectedTeamId);
            list = list.filter(e =>
                e.teamId === selectedTeamId ||
                selectedT?.memberIds?.includes(e.employeeId) ||
                selectedT?.memberNames?.some(n => n.toLowerCase() === e.employeeName.toLowerCase())
            );
        }
        if (employeeSearch) {
            list = list.filter(e =>
                e.employeeName.toLowerCase().includes(employeeSearch.toLowerCase()) ||
                e.role.toLowerCase().includes(employeeSearch.toLowerCase())
            );
        }
        if (aiEnabled && Object.keys(aiScores).length > 0) {
            list = [...list].sort((a, b) => {
                const aiA = aiScores[a.employeeId];
                const aiB = aiScores[b.employeeId];
                if (!aiA && !aiB) return 0;
                if (!aiA) return 1;
                if (!aiB) return -1;
                if (aiA.rank !== undefined && aiB.rank !== undefined && aiA.rank !== aiB.rank) {
                    return aiA.rank - aiB.rank;
                }
                return aiB.score - aiA.score;
            });
        }
        return list;
    }, [employees, selectedDepartmentId, selectedTeamId, employeeSearch, departments, teams, aiEnabled, aiScores]);

    const topRankedEmployeeId = useMemo(() => {
        if (!aiEnabled || Object.keys(aiScores).length === 0) return null;
        let topEmpId: string | null = null;
        let bestRank = Infinity;
        let bestScore = -Infinity;

        for (const emp of filteredEmployees) {
            const ai = aiScores[emp.employeeId];
            if (!ai) continue;
            const rank = ai.rank ?? Infinity;
            if (rank < bestRank) {
                bestRank = rank;
                bestScore = ai.score;
                topEmpId = emp.employeeId;
            } else if (rank === bestRank && ai.score > bestScore) {
                bestScore = ai.score;
                topEmpId = emp.employeeId;
            }
        }
        return topEmpId;
    }, [aiEnabled, aiScores, filteredEmployees]);

    const selectedEmployee = useMemo(() =>
        employees.find(e => e.employeeId === selectedEmployeeId),
        [employees, selectedEmployeeId]
    );

    const selectedTeam = useMemo(() =>
        teams.find(t => t.teamId === selectedTeamId),
        [teams, selectedTeamId]
    );

    const selectedDepartment = useMemo(() =>
        departments.find(d => d.departmentId === selectedDepartmentId),
        [departments, selectedDepartmentId]
    );

    // ── Auto-derived Assignment Scope ──
    const scope: AssignmentScope = useMemo(() => {
        if (selectedEmployeeId) return 'SingleEmployee';
        if (selectedTeamId) return 'Team';
        return 'Department';
    }, [selectedEmployeeId, selectedTeamId]);

    const targetDisplayName = useMemo(() => {
        if (selectedEmployee) return `${selectedEmployee.employeeName} (${selectedEmployee.role || 'Employee'})`;
        if (selectedTeam) return `${selectedTeam.teamName} (${selectedTeam.memberCount} members)`;
        if (selectedDepartment) return `${selectedDepartment.name} Department (${selectedDepartment.employeeCount} staff)`;
        return 'All Departments (Company-Wide)';
    }, [selectedEmployee, selectedTeam, selectedDepartment]);

    // ── Validation ──
    const validateField = (key: string, value: string | number): string => {
        switch (key) {
            case 'taskTitle': {
                const v = String(value).trim();
                if (!v) return 'Task title is required.';
                if (v.length < 3) return 'Title must be at least 3 characters.';
                if (v.length > 150) return 'Title must not exceed 150 characters.';
                return '';
            }
            case 'taskDescription': {
                const v = String(value).trim();
                if (!v) return 'Task description is required.';
                if (v.length > 2000) return 'Description must not exceed 2,000 characters.';
                return '';
            }
            case 'dueAt': {
                if (slaLocked) return '';
                if (!value) return 'Deadline is required.';
                const selected = new Date(String(value));
                const now = new Date();
                if (isNaN(selected.getTime())) return 'Invalid date format.';
                if (selected.getTime() < now.getTime() - 60000) return 'Deadline must not be in the past.';

                if (!initialIntegration) {
                    if (form.priority === 'High') {
                        const maxHigh = new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000 + 300000); // 2 days + grace
                        if (selected > maxHigh) {
                            return 'For High priority, deadline must be 1 to 2 days only from current date.';
                        }
                    } else if (form.priority === 'Medium') {
                        const maxMed = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000 + 300000); // 7 days + grace
                        if (selected > maxMed) {
                            return 'For Medium priority, deadline must be within 1 week (7 days) from current date.';
                        }
                    }
                }
                return '';
            }
            case 'priority': {
                if (!value || value === -1) return 'Priority is required.';
                return '';
            }
            default:
                return '';
        }
    };

    const validateAll = (): boolean => {
        const newErrors: Record<string, string> = {};
        ['taskTitle', 'taskDescription', 'dueAt', 'priority'].forEach(key => {
            const msg = validateField(key, (form as any)[key] ?? '');
            if (msg) newErrors[key] = msg;
        });
        setErrors(newErrors);

        if (Object.keys(newErrors).length > 0) {
            const labelMap: Record<string, string> = {
                taskTitle: 'Task Title',
                taskDescription: 'Task Description',
                dueAt: 'Deadline',
                priority: 'Priority',
            };
            const missing = Object.keys(newErrors)
                .map(key => labelMap[key] ?? key)
                .join(', ');
            setFormError(`Missing or invalid required information: ${missing}. Please check the highlighted fields.`);
            return false;
        }

        if (initialIntegration?.source === 'foms_client' && isSelectedFomsClientInactive) {
            setFormError('Client account is inactive in FOMS. Tasks cannot be created for inactive accounts.');
            return false;
        }

        if (enableDelivery) {
            if (!deliveryForm.recipientName.trim()) {
                setFormError('Recipient Full Name is required when DMS Delivery is enabled.');
                return false;
            }
            if (!deliveryForm.recipientContact.trim()) {
                setFormError('Recipient Contact Number is required when DMS Delivery is enabled.');
                return false;
            }
            if (!deliveryForm.deliveryAddress.trim()) {
                setFormError('Delivery Destination Address is required when DMS Delivery is enabled.');
                return false;
            }
        }

        return true;
    };

    // ── Destination Validation ──
    const validateDestination = (): boolean => {
        if (scope === 'SingleEmployee') {
            if (!selectedEmployee) {
                setFormError('Selected employee does not exist.');
                setValidationResult({ destinationValid: false, employeeAvailable: false, message: 'Employee not found.' });
                return false;
            }
            const isActive = employees.some(e => e.employeeId === selectedEmployeeId);
            if (!isActive) {
                setFormError('Employee record is inactive or does not exist.');
                setValidationResult({ destinationValid: false, employeeAvailable: false, message: 'Employee is inactive or does not exist.' });
                return false;
            }
            if (!selectedEmployee.isAvailable) {
                setFormError(`${selectedEmployee.employeeName} is currently ${selectedEmployee.availabilityStatus} and cannot be assigned.`);
                setValidationResult({ destinationValid: true, employeeAvailable: false, message: `${selectedEmployee.employeeName} is ${selectedEmployee.availabilityStatus}.` });
                return false;
            }
            setValidationResult({ destinationValid: true, employeeAvailable: true, message: `Employee "${selectedEmployee.employeeName}" is active and available for assignment.` });
            return true;
        }

        if (scope === 'Team') {
            const team = teams.find(t => t.teamId === selectedTeamId);
            if (!team) {
                setFormError('Selected team does not exist.');
                setValidationResult({ destinationValid: false, employeeAvailable: false, message: 'Team not found.' });
                return false;
            }
            if (!team.isActive) {
                setFormError(`Team "${team.teamName}" is inactive and cannot be assigned to.`);
                setValidationResult({ destinationValid: false, employeeAvailable: false, message: 'Team is inactive.' });
                return false;
            }
            setValidationResult({ destinationValid: true, employeeAvailable: true, message: `Team "${team.teamName}" is active (${team.memberCount} members).` });
            return true;
        }

        if (scope === 'Department') {
            if (selectedDepartmentId) {
                const dept = departments.find(d => d.departmentId === selectedDepartmentId);
                if (!dept) {
                    setFormError('Selected department does not exist.');
                    setValidationResult({ destinationValid: false, employeeAvailable: false, message: 'Department not found.' });
                    return false;
                }
                if (!dept.isActive) {
                    setFormError(`Department "${dept.name}" is inactive and cannot be assigned to.`);
                    setValidationResult({ destinationValid: false, employeeAvailable: false, message: 'Department is inactive.' });
                    return false;
                }
                setValidationResult({ destinationValid: true, employeeAvailable: true, message: `Department "${dept.name}" is active (${dept.employeeCount} staff).` });
                return true;
            } else {
                setValidationResult({ destinationValid: true, employeeAvailable: true, message: 'Company-wide assignment targeting all active departments and teams.' });
                return true;
            }
        }

        return false;
    };

    // ── Build Notification Preview ──
    const buildNotificationsPreview = () => {
        const list: NotificationPreview[] = [];
        if (scope === 'SingleEmployee' && selectedEmployee) {
            list.push({
                userId: selectedEmployee.employeeId,
                userName: selectedEmployee.employeeName,
                notificationType: 'TaskAssigned',
                channel: 'In-App + Email Notification',
            });
        } else if (scope === 'Team' && selectedTeam) {
            if (selectedTeam.memberNames.length > 0) {
                selectedTeam.memberNames.forEach(name => {
                    list.push({
                        userId: name,
                        userName: name,
                        notificationType: 'TaskAssigned',
                        channel: 'In-App + Email (Team Member)',
                    });
                });
            } else {
                list.push({
                    userId: selectedTeam.teamId,
                    userName: `${selectedTeam.teamName} (All Team Members)`,
                    notificationType: 'TaskAssigned',
                    channel: 'In-App + Email (Team Broadcast)',
                });
            }
        } else if (scope === 'Department') {
            if (selectedDepartment) {
                list.push({
                    userId: selectedDepartment.departmentId,
                    userName: `${selectedDepartment.name} Department (${selectedDepartment.employeeCount} staff)`,
                    notificationType: 'TaskAssigned',
                    channel: 'In-App + Email (Department-wide)',
                });
            } else {
                list.push({
                    userId: 'all-depts',
                    userName: `All Departments (${departments.length} departments, company-wide)`,
                    notificationType: 'TaskAssigned',
                    channel: 'In-App + Email (Organization Broadcast)',
                });
            }
        }
        setNotificationsPreview(list);
    };

    // ── Build Audit Log Preview ──
    const buildAuditLogPreview = () => {
        const scopeLabel = scope === 'SingleEmployee' ? 'Single Employee' : scope === 'Team' ? 'Whole Team' : (selectedDepartmentId ? 'Whole Department' : 'All Departments (Company-Wide)');
        const destName = targetDisplayName;
        setAuditLogPreview({
            action: 'Task Created & Assigned',
            entityType: 'Task',
            entityId: `AI-${Date.now().toString(36).toUpperCase()}`,
            details: `Assignment Target: ${scopeLabel}, Destination: ${destName}, Task: "${form.taskTitle.trim()}"`,
        });
    };

    // ── Go to Summary ──
    const handleReview = () => {
        setFormError('');
        setValidationResult(null);
        setNotificationsPreview([]);
        setAuditLogPreview(null);

        if (!validateAll()) return;

        // Run destination validation
        const isValid = validateDestination();
        if (!isValid) return;

        // Build previews
        buildNotificationsPreview();
        buildAuditLogPreview();
        setStep('summary');
        window.scrollTo({ top: 0, behavior: 'smooth' });
    };

    // ── Submit with pre-submit availability re-validation (Req #4) ──
    const recordDupDecision = async (decision: 'continue' | 'cancel', payload: any) => {
        try {
            await api.post('/api/Duplicate/decision', {
                title: payload.title,
                description: payload.description,
                decision,
                matchCount: duplicateWarnings.length,
                topSimilarity: duplicateWarnings[0]?.similarityPercentage ?? null,
                matchedTaskIds: duplicateWarnings.map(d => d.taskId),
            });
        } catch {
            // audit logging must never break the flow
        }
    };

    const handleDupContinue = async () => {
        const payload = pendingPayload;
        setPendingPayload(null);
        setDuplicateWarnings([]);
        if (payload) {
            await recordDupDecision('continue', payload);
            await submitTask(payload);
        }
    };

    const handleDupCancel = async () => {
        const payload = pendingPayload;
        setPendingPayload(null);
        setDuplicateWarnings([]);
        if (payload) await recordDupDecision('cancel', payload);
        setSubmitting(false);
    };

    const submitTask = async (payload: any) => {
        setSubmitting(true);
        try {
            const res = await api.post('/api/Task', payload);
            const created = res.data;
            const taskId = created?.data?.id ?? created?.id ?? created?.data?.Id;

            // Save DMS Delivery Details if enabled
            if (taskId && enableDelivery) {
                try {
                    await api.put(`/api/dms-integration/tasks/${taskId}/delivery-details`, {
                        recipientName: deliveryForm.recipientName.trim(),
                        recipientContact: deliveryForm.recipientContact.trim(),
                        deliveryAddress: deliveryForm.deliveryAddress.trim(),
                        area: deliveryForm.area?.trim() || '',
                        senderAddress: deliveryForm.senderAddress?.trim() || null,
                        packageDescription: deliveryForm.packageDescription?.trim() || payload.title,
                        specialInstructions: deliveryForm.specialInstructions?.trim() || null,
                        courierEmployeeId: deliveryForm.courierEmployeeId?.trim() || null,
                        ...(dmsMeta?.dmsOrderId ? { dmsOrderId: dmsMeta.dmsOrderId } : {}),
                        ...(dmsMeta?.dmsWaybillNo ? { dmsWaybillNo: dmsMeta.dmsWaybillNo } : {}),
                        ...(dmsMeta?.taskType ? { taskType: dmsMeta.taskType } : {}),
                        ...(dmsMeta?.packageType ? { packageType: dmsMeta.packageType } : {}),
                        ...(dmsMeta?.weight !== undefined && dmsMeta?.weight !== null ? { weight: dmsMeta.weight } : {}),
                        ...(dmsMeta?.itemCount !== undefined && dmsMeta?.itemCount !== null ? { itemCount: dmsMeta.itemCount } : {}),
                    });
                    if (dmsMeta?.dmsOrderId || dmsMeta?.dmsWaybillNo) {
                        try {
                            const raw = localStorage.getItem('stars_created_dms_orders');
                            const arr = raw ? JSON.parse(raw) : [];
                            const set = new Set<string>(Array.isArray(arr) ? arr : []);
                            if (dmsMeta.dmsOrderId) set.add(String(dmsMeta.dmsOrderId));
                            if (dmsMeta.dmsWaybillNo) set.add(String(dmsMeta.dmsWaybillNo));
                            localStorage.setItem('stars_created_dms_orders', JSON.stringify(Array.from(set)));
                        } catch { }
                        window.dispatchEvent(new CustomEvent('stars:dms-task-created', {
                            detail: { orderId: dmsMeta.dmsOrderId, waybillNo: dmsMeta.dmsWaybillNo, taskId }
                        }));
                    }
                } catch (delErr) {
                    console.error('Failed to attach DMS delivery details to task:', delErr);
                }
            }

            // Link FOMS Invoice Endorsement if created from FOMS Endorsement integration
            if (taskId && initialIntegration?.source === 'foms_endorsement') {
                const item = initialIntegration.item;
                try {
                    await api.post('/api/foms-integration/tasks/link-endorsement', {
                        taskId,
                        invoiceNumber: item.invoiceNumber,
                        clientName: item.clientName,
                        invoiceAmount: item.invoiceAmount,
                    });
                } catch { }
                try {
                    const raw = localStorage.getItem('stars_created_endorsements');
                    const arr = raw ? JSON.parse(raw) : [];
                    const set = new Set<string>(Array.isArray(arr) ? arr : []);
                    if (item.id) set.add(item.id);
                    if (item.taskId) set.add(item.taskId);
                    set.add(String(taskId));
                    if (item.invoiceNumber) set.add(item.invoiceNumber);
                    localStorage.setItem('stars_created_endorsements', JSON.stringify(Array.from(set)));
                } catch { }
            }

            // Link FOMS Liquidation Correction if created from FOMS Liquidation integration
            if (taskId && initialIntegration?.source === 'foms_liquidation') {
                const item = initialIntegration.item;
                try {
                    await api.post('/api/foms-integration/tasks/link-liquidation', {
                        taskId,
                        requestId: item.requestId,
                        requester: item.requester,
                        requesterEmployeeId: item.requesterEmployeeId,
                        deliveryReference: item.deliveryReference,
                        liquidationStatus: item.liquidationStatus,
                        correctionReason: item.correctionReason,
                        amount: item.amount,
                    });
                } catch { }
                try {
                    const raw = localStorage.getItem('stars_created_liquidations');
                    const arr = raw ? JSON.parse(raw) : [];
                    const set = new Set<string>(Array.isArray(arr) ? arr : []);
                    if (item.id) set.add(item.id);
                    if (item.taskId) set.add(item.taskId);
                    set.add(String(taskId));
                    if (item.requestId) set.add(item.requestId);
                    localStorage.setItem('stars_created_liquidations', JSON.stringify(Array.from(set)));
                } catch { }
            }

            // Link FOMS Collection Follow-up if created from Collection Alerts manual review
            if (taskId && initialIntegration?.source === 'foms_collection') {
                const item = initialIntegration.item;
                try {
                    await api.post('/api/foms-integration/tasks/link-collection', {
                        taskId,
                        invoiceNumber: item.invoiceNumber,
                        clientAccountId: item.clientAccountId,
                        clientName: item.clientName,
                        amountDue: item.amountDue,
                        daysOverdue: item.daysOverdue,
                        agingStatus: item.agingStatus,
                        dueDate: item.dueDate || null,
                        clientContactPerson: item.clientContactPerson || null,
                        clientContactNumber: item.clientContactNumber || null,
                        clientAddress: item.clientAddress || null,
                    });
                } catch { }
            }

            // Upload supporting documents (one or more files) if provided
            if (taskId && supportingFiles.length > 0) {
                const results = await Promise.allSettled(supportingFiles.map(async (file) => {
                    const fileFormData = new FormData();
                    fileFormData.append('file', file);
                    await api.upload(`/api/tasks/${taskId}/attachments`, fileFormData);
                }));
                const failed = results.filter(r => r.status === 'rejected').length;
                const uploaded = results.length - failed;
                setSupportingFiles([]);
                if (failed > 0) {
                    error(`${uploaded} attachment(s) uploaded, ${failed} failed.`);
                }
            }
            const createdTitle = created?.data?.title ?? created?.title ?? created?.data?.Title ?? payload.title;
            setStep('submitted');
            success(`Task "${createdTitle}" assigned successfully — Neo4j graph updated, notifications sent, audit log recorded.`);
            if (onTaskCreated) onTaskCreated();
            window.scrollTo({ top: 0, behavior: 'smooth' });
        } catch (err: any) {
            if (import.meta.env.DEV && getLocalMockEmployees().length > 0 && !err?.response?.data?.errors) {
                setStep('submitted');
                success(`Task "${payload.title}" assigned successfully (local preview).`);
                if (onTaskCreated) onTaskCreated();
                window.scrollTo({ top: 0, behavior: 'smooth' });
                return;
            }
            const status = err.response?.status;
            const serverMsg = err.response?.data?.message || err.response?.data?.Message || err.response?.data?.title || '';
            const detail = err.response?.data?.errors ? Object.values(err.response.data.errors).flat().join('. ') : '';
            const fallback = status === 500 ? 'Server error. Please check task data and try again.' : 'Failed to create task assignment.';
            setFormError(serverMsg || detail || fallback);
        } finally {
            setSubmitting(false);
        }
    };

    const handleSubmit = async () => {
        setFormError('');

        // Re-validate availability at submission moment
        if (scope === 'SingleEmployee' && selectedEmployeeId) {
            const freshEmp = employees.find(e => e.employeeId === selectedEmployeeId);
            if (!freshEmp) {
                setFormError('Selected employee no longer exists. Please go back and re-select.');
                setSubmitting(false);
                return;
            }
            if (!freshEmp.isAvailable) {
                setFormError(`${freshEmp.employeeName} is now ${freshEmp.availabilityStatus} and cannot be assigned. Availability changed since review.`);
                setSubmitting(false);
                return;
            }
        }

        setSubmitting(true);

        // Integration context for /api/Duplicate/check (Defect #94): DMS/FOMS record tasks are
        // checked by their external key only, regular STARS tasks by text similarity.
        const buildDuplicateCheckContext = (): DuplicateCheckContext => {
            const asGuid = (id?: string | null) => (id && GUID_PATTERN.test(id) ? { excludeTaskId: id } : {});
            if (enableDelivery && dmsMeta && (dmsMeta.dmsWaybillNo || dmsMeta.dmsOrderId)) {
                const orderId = Number(dmsMeta.dmsOrderId);
                return {
                    integrationSource: 'dms_pre_delivery',
                    ...(dmsMeta.dmsWaybillNo ? { externalReferenceKey: String(dmsMeta.dmsWaybillNo) } : {}),
                    ...(Number.isInteger(orderId) && orderId > 0 ? { dmsOrderId: orderId } : {}),
                };
            }
            switch (initialIntegration?.source) {
                case 'foms_endorsement':
                    return {
                        integrationSource: 'foms_endorsement',
                        externalReferenceKey: initialIntegration.item.invoiceNumber,
                        ...asGuid(initialIntegration.item.taskId),
                    };
                case 'foms_liquidation':
                    return {
                        integrationSource: 'foms_liquidation',
                        externalReferenceKey: initialIntegration.item.requestId,
                        ...asGuid(initialIntegration.item.taskId),
                    };
                case 'foms_collection':
                    return {
                        integrationSource: 'foms_collection',
                        externalReferenceKey: initialIntegration.item.invoiceNumber,
                        ...asGuid(initialIntegration.item.starsTaskId),
                    };
                case 'foms_client':
                    return { integrationSource: 'foms_client' };
                default:
                    return {};
            }
        };

        const scopeNum = scope === 'SingleEmployee' ? 0 : scope === 'Team' ? 1 : 2;

        let finalDescription = form.taskDescription.trim();
        if (initialIntegration?.source === 'foms_endorsement' && includeEndorsementDetails) {
            const contactLine = `${endorsementDetails.contactPerson || 'Client Finance Representative'}${endorsementDetails.contactNumber ? ` (${endorsementDetails.contactNumber})` : ''}`;
            finalDescription = [
                finalDescription,
                `Amount: ${endorsementDetails.amount || '₱0.00'}`,
                endorsementDetails.billingDate ? `Billing Date: ${endorsementDetails.billingDate}` : '',
                `Due Date: ${endorsementDetails.dueDate || endorsementDetails.dueTerms || '30 days upon receipt'}`,
                `Address: ${endorsementDetails.address || 'Client Office Address'}`,
                `Contact: ${contactLine}`,
                `Email: ${endorsementDetails.email || 'N/A'}`,
                `Document: ${endorsementDetails.documentUrl || 'Attached in FOMS'}`,
                endorsementDetails.remarks ? `Remarks: ${endorsementDetails.remarks}` : '',
            ].filter(Boolean).join('\n');
        } else if (initialIntegration?.source === 'foms_collection' && collectionMeta) {
            finalDescription = [
                finalDescription,
                `Invoice: ${collectionMeta.invoiceNumber}`,
                `Amount Due: ${collectionMeta.amountDueFormatted}`,
                `Aging: ${collectionMeta.agingDisplay}`,
                `Due Date: ${collectionMeta.dueDate}`,
                `Client Account: ${collectionMeta.clientAccount}`,
                `Contact: ${collectionMeta.contactDisplay}`,
                `Email: ${collectionMeta.email}`,
                `Address: ${collectionMeta.address}`,
                `Remarks: ${collectionMeta.remarks}`,
            ].join('\n');
        } else if (initialIntegration?.source === 'foms_client' && selectedFomsClient) {
            const clientTag = `[FOMS Client: ${selectedFomsClient.clientAccountId} - ${selectedFomsClient.clientName}]`;
            if (!finalDescription.includes(selectedFomsClient.clientAccountId)) {
                finalDescription = `${finalDescription}\n\n${clientTag}`;
            }
        }

        const payload = {
            title: form.taskTitle.trim(),
            description: finalDescription,
            category: form.category || undefined,
            priorityLevel: PRIORITY_MAP[form.priority as Priority] ?? 1,
            classification: form.classification,
            assignmentScope: scopeNum,
            deadline: form.dueAt ? new Date(form.dueAt).toISOString() : null,
            assignedUserIds: scope === 'SingleEmployee' ? [selectedEmployeeId] : [],
            assignedDepartmentId: scope === 'Department' ? (selectedDepartmentId || undefined) : undefined,
            teamId: scope === 'Team' ? selectedTeamId : undefined,
            isConfidential: form.isConfidential,
        };

        try {
            const checkRes = await api.post('/api/Duplicate/check', {
                title: payload.title,
                description: payload.description,
                ...buildDuplicateCheckContext(),
            });
            const checkJson = checkRes.data;
            if (checkJson?.isSuccess && checkJson?.data?.hasDuplicates && checkJson.data.matches?.length > 0) {
                setDuplicateWarnings(checkJson.data.matches);
                setPendingPayload(payload);
                setSubmitting(false);
                return;
            }
        } catch {
            // duplicate check failed — proceed with creation
        }

        await submitTask(payload);
    };

    // ── Render Duplicate Modal Helper ──
    const renderDuplicateModal = () => {
        if (duplicateWarnings.length === 0 || !pendingPayload) return null;
        return (
            <FormModal
                isOpen
                onClose={handleDupCancel}
                title="Potential duplicate task detected."
                subtitle={`The system found ${duplicateWarnings.length} similar task${duplicateWarnings.length !== 1 ? 's' : ''} in existing records. Review the matches below.`}
                size="lg"
                footer={
                    <div className="modal-actions" style={{ width: '100%', justifyContent: 'flex-end' }}>
                        <button className="btn" onClick={handleDupCancel}><X size={13} /> Cancel</button>
                        <button className="btn btn-primary" onClick={handleDupContinue}>
                            <CheckCircle2 size={13} /> Continue Anyway
                        </button>
                    </div>
                }
            >
                <div style={{ margin: '4px 0 12px', padding: '10px 12px', background: 'rgba(2, 132, 199, 0.06)', border: '1px solid rgba(2, 132, 199, 0.25)', borderRadius: 8, fontSize: 13 }}>
                    <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>New task: {pendingPayload.title}</div>
                    <div style={{ color: 'var(--text-secondary)', marginTop: 2 }}>{pendingPayload.description}</div>
                    <div style={{ marginTop: 6, fontSize: 11, color: '#0284c7' }}>
                        💡 <strong>Auto-numbering rule:</strong> If an existing task shares the exact title, the new task title will automatically receive an increment number upon creation (e.g., &quot;Title 1&quot;, &quot;Title 2&quot;).
                    </div>
                </div>
                <div style={{ overflowX: 'auto', margin: '8px 0 4px' }}>
                    <table className="table-card-data-table" style={{ width: '100%', fontSize: 13 }}>
                        <thead>
                            <tr style={{ borderBottom: '2px solid var(--border)', textAlign: 'left' }}>
                                <th style={{ padding: '8px 8px', fontWeight: 700, width: 110 }}>Similarity</th>
                                <th style={{ padding: '8px 8px', fontWeight: 700 }}>Existing Task</th>
                                <th style={{ padding: '8px 8px', fontWeight: 700 }}>Status</th>
                            </tr>
                        </thead>
                        <tbody>
                            {duplicateWarnings.map(m => (
                                <tr key={m.taskId} style={{ borderBottom: '1px solid var(--border)', textAlign: 'left' }}>
                                    <td style={{ padding: '8px', fontWeight: 700, color: m.similarityPercentage >= 90 ? 'var(--status-failed)' : m.similarityPercentage >= 80 ? '#c05c00' : m.similarityPercentage >= 70 ? '#9a6e00' : 'var(--text-primary)' }}>
                                        {m.similarityPercentage}%
                                    </td>
                                    <td style={{ padding: '8px', color: 'var(--text-primary)' }}>{m.title}</td>
                                    <td style={{ padding: '8px' }}>
                                        <StatusBadge status={m.status} size="sm" />
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </FormModal>
        );
    };

    // ── Event Handlers ──
    const setFormField = (key: keyof typeof form) =>
        (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
            const val = e.target.value;
            setForm(prev => ({ ...prev, [key]: val }));
            setFormError('');
            const msg = validateField(key, val);
            setErrors(prev => ({ ...prev, [key]: msg }));
        };

    const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(e.target.files ?? []);
        if (e.target.value) e.target.value = '';
        if (files.length === 0) return;
        const allowed = ['pdf', 'docx', 'xlsx', 'jpg', 'jpeg', 'png'];
        for (const file of files) {
            const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
            if (!allowed.includes(ext)) {
                setFormError('Invalid file format. Allowed: PDF, DOCX, XLSX, JPG, PNG.');
                return;
            }
            if (file.size > 20 * 1024 * 1024) {
                setFormError('File size must not exceed 20MB.');
                return;
            }
        }
        setFormError('');
        const existingKeys = new Set(supportingFiles.map(f => `${f.name}-${f.size}`));
        const newUnique = files.filter(f => !existingKeys.has(`${f.name}-${f.size}`));
        setSupportingFiles(prev => [...prev, ...newUnique]);
    };

    // ── Render: Field Error ──
    const FieldErr = ({ name }: { name: string }) =>
        errors[name] ? (
            <span className="ai-field-error">
                <AlertCircle size={11} />{errors[name]}
            </span>
        ) : null;

    const CharCount = ({ value, max }: { value: string; max: number }) => (
        <span className={`ai-char-count${value.length > max * 0.9 ? ' warn' : ''}${value.length >= max ? ' error' : ''}`}>
            {value.length}/{max}
        </span>
    );

    // ── Render: Submitted State ──
    if (step === 'submitted') {
        return (
            <div className="ai-container">
                {/* Stepper Header */}
                <div className="ai-stepper-header">
                    <div className="ai-stepper-step completed">
                        <div className="ai-step-num"><Check size={16} /></div>
                        <div className="ai-step-info">
                            <span className="ai-step-title">1. Task Details & Assignment</span>
                            <span className="ai-step-sub">Configured</span>
                        </div>
                    </div>
                    <div className="ai-stepper-divider completed" />
                    <div className="ai-stepper-step completed">
                        <div className="ai-step-num"><Check size={16} /></div>
                        <div className="ai-step-info">
                            <span className="ai-step-title">2. Review & Validate</span>
                            <span className="ai-step-sub">Validated</span>
                        </div>
                    </div>
                    <div className="ai-stepper-divider completed" />
                    <div className="ai-stepper-step active">
                        <div className="ai-step-num">3</div>
                        <div className="ai-step-info">
                            <span className="ai-step-title">3. Complete</span>
                            <span className="ai-step-sub">Task Assigned</span>
                        </div>
                    </div>
                </div>

                <div className="ai-full-summary-page">
                    <div className="ai-success-banner">
                        <div className="ai-success-banner-left">
                            <div className="ai-success-icon-badge">
                                <CheckCircle2 size={24} />
                            </div>
                            <div>
                                <h2>Task Assigned Successfully</h2>
                                <p className="ai-success-subtitle">
                                    The task has been created with all destination parameters and saved to the system.
                                </p>
                            </div>
                        </div>
                        <span className="ai-success-status-pill">Completed</span>
                    </div>

                    <div className="ai-summary-cards-grid" style={{ alignItems: 'start' }}>
                        <div className="ai-summary-col">
                            {/* Card 1: Task Details */}
                            <div className="ai-review-card">
                                <div className="ai-review-card-header">
                                    <h4><FileText size={15} color="var(--primary, #00A99D)" /> 1. Task Details</h4>
                                    <span style={{ background: 'rgba(16, 185, 129, 0.1)', color: '#059669' }}>Created</span>
                                </div>
                                <div className="ai-review-card-body">
                                    <div className="ai-review-row">
                                        <span className="ai-review-row-label">Title</span>
                                        <span className="ai-review-row-val">{form.taskTitle}</span>
                                    </div>
                                    {form.priority && (
                                        <div className="ai-review-row">
                                            <span className="ai-review-row-label">Priority</span>
                                            <span className="ai-review-row-val">{form.priority}</span>
                                        </div>
                                    )}
                                    {form.dueAt && (
                                        <div className="ai-review-row">
                                            <span className="ai-review-row-label">Target Deadline</span>
                                            <span className="ai-review-row-val">
                                                {new Date(form.dueAt).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })}
                                            </span>
                                        </div>
                                    )}
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 4 }}>
                                        <span className="ai-review-row-label">Description &amp; Scope</span>
                                        <div style={{ fontSize: 12.5, fontWeight: 500, color: 'var(--text-primary, #0f172a)', background: 'var(--bg-main, #f8fafc)', padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border, #e2e8f0)', lineHeight: 1.45 }}>
                                            {form.taskDescription.substring(0, 180)}{form.taskDescription.length > 180 ? '...' : ''}
                                        </div>
                                    </div>
                                </div>
                            </div>

                            {/* Card 3: Notifications Broadcasted */}
                            {notificationsPreview.length > 0 && (
                                <div className="ai-review-card">
                                    <div className="ai-review-card-header">
                                        <h4><Bell size={15} color="var(--primary, #00A99D)" /> 3. Notifications Broadcasted</h4>
                                        <span style={{ background: 'rgba(99, 102, 241, 0.1)', color: '#6366f1' }}>
                                            {notificationsPreview.length} Sent
                                        </span>
                                    </div>
                                    <div className="ai-review-card-body">
                                        <span className="ai-review-row-label">Recipients</span>
                                        <div className="ai-summary-notif-list" style={{ maxHeight: 130, overflowY: 'auto' }}>
                                            {notificationsPreview.map((n, i) => (
                                                <div key={i} className="ai-summary-notif-item">
                                                    <span className="ai-summary-notif-user">{n.userName}</span>
                                                    <span className="ai-notif-type">{n.notificationType}</span>
                                                    <span className="ai-summary-notif-channel">{n.channel}</span>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                </div>
                            )}
                        </div>

                        <div className="ai-summary-col">
                            {/* Card 2: Assignment Destination */}
                            <div className="ai-review-card">
                                <div className="ai-review-card-header">
                                    <h4><Briefcase size={15} color="var(--primary, #00A99D)" /> 2. Assignment Destination</h4>
                                    <span style={{ background: 'rgba(0, 169, 157, 0.1)', color: '#00A99D' }}>
                                        {scope === 'SingleEmployee' ? 'Single Employee' : scope === 'Team' ? 'Team' : 'Department'}
                                    </span>
                                </div>
                                <div className="ai-review-card-body">
                                    <div className="ai-review-row">
                                        <span className="ai-review-row-label">Scope</span>
                                        <span className="ai-review-row-val">
                                            {scope === 'SingleEmployee' ? 'Single Employee' : scope === 'Team' ? 'Team Assignment' : 'Department-Wide'}
                                        </span>
                                    </div>
                                    <div className="ai-review-row">
                                        <span className="ai-review-row-label">Target Assignee</span>
                                        <span className="ai-review-row-val" style={{ color: '#00A99D', fontWeight: 700 }}>{targetDisplayName}</span>
                                    </div>
                                    {selectedDepartmentId && (
                                        <div className="ai-review-row">
                                            <span className="ai-review-row-label">Department</span>
                                            <span className="ai-review-row-val">
                                                {departments.find(d => d.id === selectedDepartmentId)?.name || 'Selected Department'}
                                            </span>
                                        </div>
                                    )}
                                    {selectedTeamId && (
                                        <div className="ai-review-row">
                                            <span className="ai-review-row-label">Team</span>
                                            <span className="ai-review-row-val">
                                                {teams.find(t => t.id === selectedTeamId)?.name || 'Selected Team'}
                                            </span>
                                        </div>
                                    )}
                                </div>
                            </div>

                            {/* Card 4: Audit Trail Logged */}
                            {auditLogPreview && (
                                <div className="ai-review-card">
                                    <div className="ai-review-card-header">
                                        <h4><Shield size={15} color="var(--primary, #00A99D)" /> 4. Audit Trail Logged</h4>
                                        <span style={{ background: 'rgba(16, 185, 129, 0.1)', color: '#059669' }}>Recorded</span>
                                    </div>
                                    <div className="ai-review-card-body">
                                        <span className="ai-review-row-label">Audit Log Entry</span>
                                        <div className="ai-summary-audit" style={{ padding: '10px 12px' }}>
                                            <div className="ai-summary-audit-row">
                                                <span className="ai-audit-label">Action:</span>
                                                <span>{auditLogPreview.action}</span>
                                            </div>
                                            <div className="ai-summary-audit-row">
                                                <span className="ai-audit-label">Entity:</span>
                                                <span>{auditLogPreview.entityType} #{auditLogPreview.entityId}</span>
                                            </div>
                                            <div className="ai-summary-audit-row">
                                                <span className="ai-audit-label">Details:</span>
                                                <span>{auditLogPreview.details}</span>
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* Card 5: DMS Delivery Queued (if enabled) */}
                        {enableDelivery && (
                            <div className="ai-review-card" style={{ gridColumn: '1 / -1' }}>
                                <div className="ai-review-card-header">
                                    <h4><Truck size={15} color="#0284c7" /> 5. DMS Delivery Queued</h4>
                                    <span style={{ background: 'rgba(2, 132, 199, 0.1)', color: '#0284c7' }}>Auto-Waybill</span>
                                </div>
                                <div className="ai-review-card-body">
                                    <div className="ai-review-row">
                                        <span className="ai-review-row-label">Recipient</span>
                                        <span className="ai-review-row-val">{deliveryForm.recipientName}</span>
                                    </div>
                                    <div className="ai-review-row">
                                        <span className="ai-review-row-label">Destination</span>
                                        <span className="ai-review-row-val">{deliveryForm.deliveryAddress}</span>
                                    </div>
                                    <div className="ai-review-row">
                                        <span className="ai-review-row-label">Waybill Status</span>
                                        <span className="ai-review-row-val">Queued — will auto-generate in DMS upon task completion</span>
                                    </div>
                                </div>
                            </div>
                        )}

                        {/* Card 5 (FOMS): FOMS Integration Linked */}
                        {initialIntegration && initialIntegration.source !== 'dms_pre_delivery' && (
                            <div className="ai-review-card" style={{ gridColumn: '1 / -1' }}>
                                <div className="ai-review-card-header">
                                    <h4><FileCheck size={15} color="#00A99D" /> 5. FOMS Integration Linked</h4>
                                    <span style={{ background: 'rgba(0, 169, 157, 0.12)', color: '#007a71' }}>Synced to FOMS</span>
                                </div>
                                <div className="ai-review-card-body">
                                    {initialIntegration.source === 'foms_endorsement' && (
                                        <>
                                            <div className="ai-review-row">
                                                <span className="ai-review-row-label">Invoice Number</span>
                                                <span className="ai-review-row-val">{endorsementDetails.invoiceNumber}</span>
                                            </div>
                                            <div className="ai-review-row">
                                                <span className="ai-review-row-label">Client</span>
                                                <span className="ai-review-row-val">{endorsementDetails.clientName}</span>
                                            </div>
                                            <div className="ai-review-row">
                                                <span className="ai-review-row-label">Amount</span>
                                                <span className="ai-review-row-val">{endorsementDetails.amount}</span>
                                            </div>
                                        </>
                                    )}
                                    {initialIntegration.source === 'foms_liquidation' && liquidationMeta && (
                                        <>
                                            <div className="ai-review-row">
                                                <span className="ai-review-row-label">Request ID</span>
                                                <span className="ai-review-row-val">{liquidationMeta.requestId}</span>
                                            </div>
                                            <div className="ai-review-row">
                                                <span className="ai-review-row-label">Requester</span>
                                                <span className="ai-review-row-val">{liquidationMeta.requesterLabel}</span>
                                            </div>
                                            <div className="ai-review-row">
                                                <span className="ai-review-row-label">Total Liquidated</span>
                                                <span className="ai-review-row-val">{liquidationMeta.totalLiquidatedFormatted}</span>
                                            </div>
                                        </>
                                    )}
                                    {initialIntegration.source === 'foms_collection' && collectionMeta && (
                                        <>
                                            <div className="ai-review-row">
                                                <span className="ai-review-row-label">Invoice Number</span>
                                                <span className="ai-review-row-val">{collectionMeta.invoiceNumber}</span>
                                            </div>
                                            <div className="ai-review-row">
                                                <span className="ai-review-row-label">Client Account</span>
                                                <span className="ai-review-row-val">{collectionMeta.clientAccount}</span>
                                            </div>
                                            <div className="ai-review-row">
                                                <span className="ai-review-row-label">Amount Due</span>
                                                <span className="ai-review-row-val">{collectionMeta.amountDueFormatted}</span>
                                            </div>
                                        </>
                                    )}
                                    {initialIntegration.source === 'foms_client' && selectedFomsClient && (
                                        <>
                                            <div className="ai-review-row">
                                                <span className="ai-review-row-label">Client Account</span>
                                                <span className="ai-review-row-val">{selectedFomsClient.clientAccountId} - {selectedFomsClient.clientName}</span>
                                            </div>
                                            <div className="ai-review-row">
                                                <span className="ai-review-row-label">Status</span>
                                                <span className="ai-review-row-val">{selectedFomsClient.status}</span>
                                            </div>
                                        </>
                                    )}
                                </div>
                            </div>
                        )}
                    </div>

                    <div className="ai-summary-footer-bar">
                        <div>
                            {onBack && (
                                <button className="btn" onClick={onBack} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 16px', fontSize: 12.5, fontWeight: 600 }}>
                                    ← Back to Task List
                                </button>
                            )}
                        </div>
                        <button
                            className="btn btn-primary"
                            onClick={() => {
                                setForm({
                                    taskTitle: '',
                                    taskDescription: '',
                                    dueAt: '',
                                    priority: '',
                                    classification: 0,
                                    category: '',
                                    isConfidential: false,
                                });
                                setSelectedDepartmentId('');
                                setSelectedTeamId('');
                                setSelectedEmployeeId('');
                                setSupportingFiles([]);
                                setEnableDelivery(false);
                                setDeliveryForm({
                                    recipientName: '',
                                    recipientContact: '',
                                    deliveryAddress: '',
                                    area: '',
                                    senderAddress: '',
                                    packageDescription: '',
                                    courierEmployeeId: '',
                                    specialInstructions: '',
                                });
                                setStep('form');
                            }}
                            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 18px', fontSize: 12.5, fontWeight: 600, background: 'var(--teal, #00A99D)', borderColor: 'var(--teal, #00A99D)', color: '#fff' }}
                        >
                            <Plus size={14} /> Create Another Task
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    // ── Render: Full-Page Summary Review (Step === 'summary') ──
    if (step === 'summary') {
        const priorityRange = getPriorityDeadlineRange(form.priority);
        return (
            <div className="ai-container">
                {/* Stepper Header */}
                <div className="ai-stepper-header">
                    <div className="ai-stepper-step completed" onClick={() => setStep('form')} style={{ cursor: 'pointer' }}>
                        <div className="ai-step-num"><Check size={16} /></div>
                        <div className="ai-step-info">
                            <span className="ai-step-title">1. Task Details & Assignment</span>
                            <span className="ai-step-sub">Click to edit</span>
                        </div>
                    </div>
                    <div className="ai-stepper-divider completed" />
                    <div className="ai-stepper-step active">
                        <div className="ai-step-num">2</div>
                        <div className="ai-step-info">
                            <span className="ai-step-title">2. Review & Validate</span>
                            <span className="ai-step-sub">Final Verification</span>
                        </div>
                    </div>
                    <div className="ai-stepper-divider" />
                    <div className="ai-stepper-step">
                        <div className="ai-step-num">3</div>
                        <div className="ai-step-info">
                            <span className="ai-step-title">3. Complete</span>
                            <span className="ai-step-sub">Pending confirmation</span>
                        </div>
                    </div>
                </div>

                <div className="ai-full-summary-page">
                    {/* Top Bar */}
                    <div className="ai-summary-top-bar">
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <span style={{ fontSize: 18, fontWeight: 700, color: 'var(--text-primary)' }}>
                                    Assignment Summary & Validation Review
                                </span>
                                <span style={{ padding: '2px 8px', borderRadius: 12, background: 'rgba(0, 169, 157, 0.1)', color: 'var(--teal, #00A99D)', fontSize: 11, fontWeight: 700 }}>
                                    Ready for Assignment
                                </span>
                            </div>
                            <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                                Review all task parameters, destination availability, SLA compliance, and notification previews before assigning.
                            </span>
                        </div>
                    </div>

                    {/* Form Error if any during submit */}
                    {formError && (
                        <div className="ai-error-banner" style={{ margin: 0 }}>
                            <AlertCircle size={15} /><span>{formError}</span>
                            <button onClick={() => setFormError('')}><X size={13} /></button>
                        </div>
                    )}

                    {/* Step 8: Destination Validation Banner */}
                    {validationResult && (
                        <div className={`ai-validation-banner ${validationResult.destinationValid && validationResult.employeeAvailable ? 'success' : 'error'}`}>
                            {validationResult.destinationValid && validationResult.employeeAvailable ? (
                                <><CheckCircle2 size={16} /> <strong>Validation Passed:</strong> {validationResult.message}</>
                            ) : (
                                <><AlertCircle size={16} /> <strong>Validation Warning:</strong> {validationResult.message}</>
                            )}
                        </div>
                    )}

                    {/* SLA Banner */}
                    {form.priority === 'Urgent' && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 16px', borderRadius: 10, background: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c', fontSize: 13 }}>
                            <Lock size={16} />
                            <div>
                                <strong>Urgent Priority SLA Enforced:</strong> 24-Hour strict turnaround window. Escalation rules activate if pending coordinator review beyond SLA threshold.
                            </div>
                        </div>
                    )}

                    {/* 4-Card Structured Grid */}
                    <div className="ai-summary-cards-grid">
                        {/* Card 1: Task Details */}
                        <div className="ai-review-card">
                            <div className="ai-review-card-header">
                                <h4><FileText size={16} color="var(--primary, #00A99D)" /> 1. Task Information</h4>
                                {form.isConfidential && (
                                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 8px', borderRadius: 12, background: 'rgba(239, 68, 68, 0.1)', color: '#ef4444', fontSize: 11, fontWeight: 700 }}>
                                        <Lock size={10} /> Confidential
                                    </span>
                                )}
                            </div>
                            <div className="ai-review-card-body">
                                <div className="ai-review-row">
                                    <span className="ai-review-row-label">Title</span>
                                    <span className="ai-review-row-val" style={{ fontWeight: 700 }}>{form.taskTitle}</span>
                                </div>
                                <div className="ai-review-row">
                                    <span className="ai-review-row-label">Category</span>
                                    <span className="ai-review-row-val">{form.category || 'General Operations'}</span>
                                </div>
                                <div className="ai-review-row">
                                    <span className="ai-review-row-label">Attachments</span>
                                    <span className="ai-review-row-val">
                                        {supportingFiles.length > 0 ? `${supportingFiles.length} file(s) attached` : 'None'}
                                    </span>
                                </div>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
                                    <span className="ai-review-row-label">Description & Scope of Work</span>
                                    <div style={{ padding: '10px 12px', background: 'var(--bg-main, #f8fafc)', borderRadius: 8, border: '1px solid var(--border, #e2e8f0)', fontSize: 12.5, lineHeight: 1.5, color: 'var(--text-primary)', maxHeight: 160, overflowY: 'auto', whiteSpace: 'pre-wrap' }}>
                                        {form.taskDescription}
                                    </div>
                                </div>
                            </div>
                        </div>

                        {/* Card 2: Assignment & Routing Hierarchy */}
                        <div className="ai-review-card">
                            <div className="ai-review-card-header">
                                <h4><Briefcase size={16} color="var(--primary, #00A99D)" /> 2. Assignment & Routing</h4>
                                <span style={{
                                    padding: '2px 8px',
                                    borderRadius: 12,
                                    background: scope === 'SingleEmployee' ? 'rgba(2, 132, 199, 0.1)' : scope === 'Team' ? 'rgba(16, 185, 129, 0.1)' : 'rgba(245, 158, 11, 0.1)',
                                    color: scope === 'SingleEmployee' ? '#0284c7' : scope === 'Team' ? '#10b981' : '#f59e0b',
                                    fontSize: 11,
                                    fontWeight: 700
                                }}>
                                    {scope === 'SingleEmployee' ? 'Single Employee' : scope === 'Team' ? 'Team Scope' : 'Department Scope'}
                                </span>
                            </div>
                            <div className="ai-review-card-body">
                                <div className="ai-review-row">
                                    <span className="ai-review-row-label">Selected Department</span>
                                    <span className="ai-review-row-val">
                                        {selectedDepartment ? `${selectedDepartment.name} (${selectedDepartment.code || 'DEP'})` : 'All Departments (Company-Wide)'}
                                    </span>
                                </div>
                                <div className="ai-review-row">
                                    <span className="ai-review-row-label">Selected Team</span>
                                    <span className="ai-review-row-val">
                                        {selectedTeam ? selectedTeam.teamName : (selectedDepartmentId ? 'Whole Department (All Teams)' : 'Company-Wide')}
                                    </span>
                                </div>
                                <div className="ai-review-row">
                                    <span className="ai-review-row-label">Target Assignee</span>
                                    <span className="ai-review-row-val" style={{ fontWeight: 700, color: 'var(--teal, #00A99D)' }}>
                                        {targetDisplayName}
                                    </span>
                                </div>
                                {selectedEmployee && (
                                    <>
                                        <div className="ai-review-row">
                                            <span className="ai-review-row-label">Availability Status</span>
                                            <span className="ai-review-row-val" style={{ color: selectedEmployee.isAvailable ? '#059669' : '#dc2626' }}>
                                                ● {selectedEmployee.availabilityStatus}
                                            </span>
                                        </div>
                                        <div className="ai-review-row">
                                            <span className="ai-review-row-label">Current Workload</span>
                                            <span className="ai-review-row-val">
                                                {selectedEmployee.activeTaskCount} active task{selectedEmployee.activeTaskCount !== 1 ? 's' : ''}
                                            </span>
                                        </div>
                                        {aiEnabled && aiScores[selectedEmployee.employeeId] && (
                                            <div className="ai-review-row">
                                                <span className="ai-review-row-label">AI Suitability Score</span>
                                                <span className="ai-review-row-val" style={{ color: '#0284c7', fontWeight: 700 }}>
                                                    {aiScores[selectedEmployee.employeeId].score.toFixed(4)}
                                                </span>
                                            </div>
                                        )}
                                    </>
                                )}
                            </div>
                        </div>

                        {/* Card 3: Timeline & SLA */}
                        <div className="ai-review-card">
                            <div className="ai-review-card-header">
                                <h4><Clock size={16} color="var(--primary, #00A99D)" /> 3. Timeline & SLA Rules</h4>
                                <span className={`ai-priority-hint ai-priority-${form.priority.toLowerCase()}`} style={{ margin: 0, padding: '2px 8px', fontSize: 11, borderRadius: 12 }}>
                                    {form.priority} Priority
                                </span>
                            </div>
                            <div className="ai-review-card-body">
                                <div className="ai-review-row">
                                    <span className="ai-review-row-label">Priority Level</span>
                                    <span className="ai-review-row-val">
                                        {form.priority === 'Urgent' ? '🔴 Urgent' : form.priority === 'High' ? '🟠 High' : form.priority === 'Medium' ? '🟡 Medium' : '🟢 Low'}
                                    </span>
                                </div>
                                <div className="ai-review-row">
                                    <span className="ai-review-row-label">Target Deadline</span>
                                    <span className="ai-review-row-val" style={{ fontWeight: 700 }}>
                                        {form.dueAt ? new Date(form.dueAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'None'}
                                    </span>
                                </div>
                                <div className="ai-review-row">
                                    <span className="ai-review-row-label">SLA Rule Policy</span>
                                    <span className="ai-review-row-val">
                                        {priorityRange.helperText}
                                    </span>
                                </div>
                                <div className="ai-review-row">
                                    <span className="ai-review-row-label">Overdue Escalation</span>
                                    <span className="ai-review-row-val">
                                        {form.priority === 'Urgent' ? 'Automatic (Immediate coordinator ping)' : 'Standard dashboard SLA trigger'}
                                    </span>
                                </div>
                            </div>
                        </div>

                        {/* Card 4: Audit & Notifications */}
                        <div className="ai-review-card">
                            <div className="ai-review-card-header">
                                <h4><Shield size={16} color="var(--primary, #00A99D)" /> 4. Audit & Notifications</h4>
                                <span style={{ padding: '2px 8px', borderRadius: 12, background: 'rgba(99, 102, 241, 0.1)', color: '#6366f1', fontSize: 11, fontWeight: 700 }}>
                                    {notificationsPreview.length} Notification{notificationsPreview.length !== 1 ? 's' : ''}
                                </span>
                            </div>
                            <div className="ai-review-card-body">
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                                    <span className="ai-review-row-label">Notification Recipients</span>
                                    <div className="ai-summary-notif-list" style={{ maxHeight: 110, overflowY: 'auto' }}>
                                        {notificationsPreview.map((n, i) => (
                                            <div key={i} className="ai-summary-notif-item">
                                                <span className="ai-summary-notif-user">{n.userName}</span>
                                                <span className="ai-summary-notif-channel">{n.channel}</span>
                                            </div>
                                        ))}
                                    </div>
                                </div>

                                {auditLogPreview && (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 6 }}>
                                        <span className="ai-review-row-label">Audit Log Entry to be Recorded</span>
                                        <div className="ai-summary-audit" style={{ fontSize: 11.5, padding: '8px 10px' }}>
                                            <div className="ai-summary-audit-row">
                                                <span className="ai-audit-label">Action:</span>
                                                <span>{auditLogPreview.action}</span>
                                            </div>
                                            <div className="ai-summary-audit-row">
                                                <span className="ai-audit-label">Target:</span>
                                                <span>{targetDisplayName}</span>
                                            </div>
                                        </div>
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* Card 5: DMS Delivery & Dispatch Details (if enabled) */}
                        {enableDelivery && (
                            <div className="ai-review-card" style={{ border: '1.5px solid var(--primary, #0284c7)', gridColumn: 'span 2' }}>
                                <div className="ai-review-card-header">
                                    <h4><Truck size={16} color="var(--primary, #0284c7)" /> 5. DMS Delivery Dispatch (Enabled)</h4>
                                    <span style={{ padding: '2px 8px', borderRadius: 12, background: 'rgba(2, 132, 199, 0.1)', color: 'var(--primary, #0284c7)', fontSize: 11, fontWeight: 700 }}>
                                        Auto-Waybill on Completion
                                    </span>
                                </div>
                                <div className="ai-review-card-body" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px 16px' }}>
                                    <div className="ai-review-row">
                                        <span className="ai-review-row-label">Recipient</span>
                                        <span className="ai-review-row-val" style={{ fontWeight: 600 }}>{deliveryForm.recipientName} ({deliveryForm.recipientContact})</span>
                                    </div>
                                    <div className="ai-review-row">
                                        <span className="ai-review-row-label">Destination Address</span>
                                        <span className="ai-review-row-val">{deliveryForm.deliveryAddress}{deliveryForm.area ? `, ${deliveryForm.area}` : ''}</span>
                                    </div>
                                    <div className="ai-review-row">
                                        <span className="ai-review-row-label">Sender Pickup Address</span>
                                        <span className="ai-review-row-val">{deliveryForm.senderAddress || 'STARS Operations Office (Default)'}</span>
                                    </div>
                                    <div className="ai-review-row">
                                        <span className="ai-review-row-label">Package Description</span>
                                        <span className="ai-review-row-val">{deliveryForm.packageDescription || form.taskTitle}</span>
                                    </div>
                                    {deliveryForm.courierEmployeeId && (
                                        <div className="ai-review-row">
                                            <span className="ai-review-row-label">Assigned Courier ID</span>
                                            <span className="ai-review-row-val">{deliveryForm.courierEmployeeId}</span>
                                        </div>
                                    )}
                                    {deliveryForm.specialInstructions && (
                                        <div className="ai-review-row" style={{ gridColumn: 'span 2' }}>
                                            <span className="ai-review-row-label">Special Instructions</span>
                                            <span className="ai-review-row-val" style={{ fontStyle: 'italic' }}>{deliveryForm.specialInstructions}</span>
                                        </div>
                                    )}
                                </div>
                            </div>
                        )}
                        {/* Card 5 (FOMS): FOMS Integration Details */}
                        {initialIntegration && initialIntegration.source !== 'dms_pre_delivery' && (
                            <div className="ai-review-card" style={{ border: '1.5px solid var(--primary, #00A99D)', gridColumn: 'span 2' }}>
                                <div className="ai-review-card-header">
                                    <h4><FileCheck size={16} color="var(--primary, #00A99D)" /> 5. FOMS Integration Details</h4>
                                    <span style={{ padding: '2px 8px', borderRadius: 12, background: 'rgba(0, 169, 157, 0.12)', color: '#007a71', fontSize: 11, fontWeight: 700 }}>
                                        Synced with FOMS
                                    </span>
                                </div>
                                <div className="ai-review-card-body" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px 16px' }}>
                                    {initialIntegration.source === 'foms_endorsement' && (
                                        <>
                                            <div className="ai-review-row">
                                                <span className="ai-review-row-label">Invoice Number</span>
                                                <span className="ai-review-row-val" style={{ fontWeight: 600 }}>{endorsementDetails.invoiceNumber}</span>
                                            </div>
                                            <div className="ai-review-row">
                                                <span className="ai-review-row-label">Client Name</span>
                                                <span className="ai-review-row-val">{endorsementDetails.clientName}</span>
                                            </div>
                                            <div className="ai-review-row">
                                                <span className="ai-review-row-label">Invoice Amount</span>
                                                <span className="ai-review-row-val">{endorsementDetails.amount}</span>
                                            </div>
                                            <div className="ai-review-row">
                                                <span className="ai-review-row-label">Contact Person</span>
                                                <span className="ai-review-row-val">{endorsementDetails.contactPerson}</span>
                                            </div>
                                        </>
                                    )}
                                    {initialIntegration.source === 'foms_liquidation' && liquidationMeta && (
                                        <>
                                            <div className="ai-review-row">
                                                <span className="ai-review-row-label">Request ID</span>
                                                <span className="ai-review-row-val" style={{ fontWeight: 600 }}>{liquidationMeta.requestId}</span>
                                            </div>
                                            <div className="ai-review-row">
                                                <span className="ai-review-row-label">Requester</span>
                                                <span className="ai-review-row-val">{liquidationMeta.requesterLabel}</span>
                                            </div>
                                            <div className="ai-review-row">
                                                <span className="ai-review-row-label">Total Liquidated</span>
                                                <span className="ai-review-row-val">{liquidationMeta.totalLiquidatedFormatted}</span>
                                            </div>
                                            <div className="ai-review-row">
                                                <span className="ai-review-row-label">Correction Reason</span>
                                                <span className="ai-review-row-val">{liquidationMeta.correctionReason}</span>
                                            </div>
                                        </>
                                    )}
                                    {initialIntegration.source === 'foms_collection' && collectionMeta && (
                                        <>
                                            <div className="ai-review-row">
                                                <span className="ai-review-row-label">Invoice Number</span>
                                                <span className="ai-review-row-val" style={{ fontWeight: 600 }}>{collectionMeta.invoiceNumber}</span>
                                            </div>
                                            <div className="ai-review-row">
                                                <span className="ai-review-row-label">Client Account</span>
                                                <span className="ai-review-row-val">{collectionMeta.clientAccount}</span>
                                            </div>
                                            <div className="ai-review-row">
                                                <span className="ai-review-row-label">Amount Due</span>
                                                <span className="ai-review-row-val">{collectionMeta.amountDueFormatted}</span>
                                            </div>
                                            <div className="ai-review-row">
                                                <span className="ai-review-row-label">Aging Status</span>
                                                <span className="ai-review-row-val">{collectionMeta.agingDisplay}</span>
                                            </div>
                                        </>
                                    )}
                                    {initialIntegration.source === 'foms_client' && selectedFomsClient && (
                                        <>
                                            <div className="ai-review-row">
                                                <span className="ai-review-row-label">Client Account</span>
                                                <span className="ai-review-row-val" style={{ fontWeight: 600 }}>{selectedFomsClient.clientAccountId} - {selectedFomsClient.clientName}</span>
                                            </div>
                                            <div className="ai-review-row">
                                                <span className="ai-review-row-label">Account Status</span>
                                                <span className="ai-review-row-val">{selectedFomsClient.status}</span>
                                            </div>
                                        </>
                                    )}
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Bottom Action Bar */}
                    <div className="ai-summary-footer-bar">
                        <button
                            type="button"
                            className="btn"
                            onClick={() => {
                                setStep('form');
                                window.scrollTo({ top: 0, behavior: 'smooth' });
                            }}
                            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600, padding: '9px 20px', fontSize: 13 }}
                        >
                            <ChevronLeft size={15} /> Revise Parameters
                        </button>
                        <button
                            type="button"
                            className="btn btn-primary"
                            onClick={handleSubmit}
                            disabled={submitting}
                            style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 6,
                                background: 'var(--ok, #059669)',
                                borderColor: 'var(--ok, #059669)',
                                color: '#fff',
                                fontWeight: 700,
                                padding: '9px 26px',
                                fontSize: 14,
                                boxShadow: '0 4px 14px rgba(5, 150, 105, 0.35)'
                            }}
                        >
                            {submitting ? (
                                <><Loader2 size={16} className="ai-spin" /> Creating & Assigning Task...</>
                            ) : (
                                <><Save size={16} /> Confirm & Assign Task</>
                            )}
                        </button>
                    </div>
                </div>

                {renderDuplicateModal()}
            </div>
        );
    }

    // ── Render: Form View (2-Column Layout) ──
    const priorityRange = getPriorityDeadlineRange(form.priority);
    const quickPicks = getQuickPickOptions(form.priority);

    return (
        <div className="ai-container">
            {/* Stepper Header */}
            <div className="ai-stepper-header">
                <div className="ai-stepper-step active">
                    <div className="ai-step-num">1</div>
                    <div className="ai-step-info">
                        <span className="ai-step-title">1. Task Details & Assignment</span>
                        <span className="ai-step-sub">In progress</span>
                    </div>
                </div>
                <div className="ai-stepper-divider" />
                <div className="ai-stepper-step">
                    <div className="ai-step-num">2</div>
                    <div className="ai-step-info">
                        <span className="ai-step-title">2. Review & Validate</span>
                        <span className="ai-step-sub">Next step</span>
                    </div>
                </div>
                <div className="ai-stepper-divider" />
                <div className="ai-stepper-step">
                    <div className="ai-step-num">3</div>
                    <div className="ai-step-info">
                        <span className="ai-step-title">3. Complete</span>
                        <span className="ai-step-sub">Final step</span>
                    </div>
                </div>
            </div>

            {/* Active Integration Banner (DMS or FOMS) */}
            {initialIntegration && (
                <div
                    data-testid="create-task-integration-banner"
                    style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: 12,
                        padding: '12px 16px',
                        marginBottom: 14,
                        borderRadius: 10,
                        border: initialIntegration.source === 'dms_pre_delivery'
                            ? '1.5px solid rgba(2, 132, 199, 0.35)'
                            : '1.5px solid rgba(0, 169, 157, 0.4)',
                        background: initialIntegration.source === 'dms_pre_delivery'
                            ? 'rgba(2, 132, 199, 0.06)'
                            : 'rgba(0, 169, 157, 0.06)',
                    }}
                >
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, flex: '1 1 220px', minWidth: 0 }}>
                        {initialIntegration.source === 'dms_pre_delivery' ? (
                            <Truck size={18} color="#0284c7" />
                        ) : initialIntegration.source === 'foms_endorsement' ? (
                            <FileCheck size={18} color="#00A99D" />
                        ) : initialIntegration.source === 'foms_liquidation' || initialIntegration.source === 'foms_collection' ? (
                            <Receipt size={18} color="#00A99D" />
                        ) : (
                            <Building2 size={18} color="#00A99D" />
                        )}
                        <div>
                            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>
                                {initialIntegration.source === 'dms_pre_delivery' && `DMS Pre-Delivery Integration — Waybill ${initialIntegration.order.waybillNo}`}
                                {initialIntegration.source === 'foms_endorsement' && `FOMS Invoice Endorsement Integration — ${initialIntegration.item.invoiceNumber}`}
                                {initialIntegration.source === 'foms_liquidation' && `FOMS Liquidation Correction Integration — ${initialIntegration.item.requestId}`}
                                {initialIntegration.source === 'foms_collection' && `FOMS Collection Alert Integration — ${initialIntegration.item.invoiceNumber}`}
                                {initialIntegration.source === 'foms_client' && `FOMS Client Account Integration — ${selectedFomsClient?.clientName || initialIntegration.client.clientName}`}
                            </div>
                            <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                                {initialIntegration.source === 'dms_pre_delivery'
                                    ? 'Pre-filled from Delivery Management System (DMS). Completing and approving this task will dispatch the waybill.'
                                    : 'Pre-filled from Financial Operations Management System (FOMS). Review details and assign an active STARS employee.'}
                            </div>
                        </div>
                    </div>
                    {onClearIntegration && (
                        <button
                            type="button"
                            className="btn"
                            onClick={onClearIntegration}
                            style={{ fontSize: 12, padding: '6px 12px', whiteSpace: 'nowrap' }}
                        >
                            Switch to Standard Task
                        </button>
                    )}
                </div>
            )}

            <div className="ai-creation-layout">
                {/* ── LEFT COLUMN: Task Details & Cascading Assignment ── */}
                <div className="ai-creation-main">
                    {/* SECTION 1: Task Details */}
                    <div className="ai-card">
                        <div className="ai-card-header">
                            <FileText size={18} color="var(--primary, #00A99D)" />
                            <h3>Task Details</h3>
                        </div>
                        <p className="ai-card-desc">Fill in the objectives, schedule, and priority for the task.</p>

                        <div className="ai-form-grid">
                            {/* Title */}
                            <div className="ai-field ai-field-full">
                                <div className="ai-suggest-label-row">
                                    <label style={{ marginBottom: 0 }}>Task Title <span className="ai-required">*</span></label>
                                    <AiTextSuggestButton mode="title" state={aiTitleSuggest} />
                                </div>
                                <input
                                    value={form.taskTitle}
                                    onChange={setFormField('taskTitle')}
                                    placeholder="e.g. Audit Q3 Inventory and Reconcile Logs"
                                    className={errors.taskTitle ? 'ai-input-error' : ''}
                                    maxLength={150}
                                />
                                <AiTextSuggestPreview
                                    mode="title"
                                    state={aiTitleSuggest}
                                    onApply={val => {
                                        setForm(prev => ({ ...prev, taskTitle: val }));
                                        setFormError('');
                                        setErrors(prev => ({ ...prev, taskTitle: validateField('taskTitle', val) }));
                                    }}
                                />
                                <div className="ai-field-bottom">
                                    <FieldErr name="taskTitle" />
                                    {!errors.taskTitle && form.taskTitle.trim().length >= 3 && (
                                        <span className="ai-valid-feedback">✓ Looks good</span>
                                    )}
                                    <CharCount value={form.taskTitle} max={150} />
                                </div>
                            </div>

                            {/* Description */}
                            <div className="ai-field ai-field-full">
                                <div className="ai-suggest-label-row">
                                    <label style={{ marginBottom: 0 }}>Description <span className="ai-required">*</span></label>
                                    <AiTextSuggestButton mode="description" state={aiDescSuggest} />
                                </div>
                                <textarea
                                    value={form.taskDescription}
                                    onChange={setFormField('taskDescription')}
                                    placeholder="Describe the task scope, requirements, expected outcomes, and any specific instructions..."
                                    rows={3}
                                    className={errors.taskDescription ? 'ai-input-error' : ''}
                                    maxLength={2000}
                                />
                                <AiTextSuggestPreview
                                    mode="description"
                                    state={aiDescSuggest}
                                    onApply={val => {
                                        setForm(prev => ({ ...prev, taskDescription: val }));
                                        setFormError('');
                                        setErrors(prev => ({ ...prev, taskDescription: validateField('taskDescription', val) }));
                                    }}
                                />
                                <div className="ai-field-bottom">
                                    <FieldErr name="taskDescription" />
                                    <CharCount value={form.taskDescription} max={2000} />
                                </div>
                            </div>

                            {/* Priority + Due Date */}
                            <div className="ai-field-row">
                                <div className="ai-field">
                                    <label>Priority <span className="ai-required">*</span></label>
                                    <select
                                        value={form.priority}
                                        onChange={e => {
                                            const val = e.target.value as Priority;
                                            const range = getPriorityDeadlineRange(val);
                                            let newDueAt = form.dueAt;
                                            if (val === 'Urgent') {
                                                const d = new Date();
                                                d.setHours(d.getHours() + 24);
                                                newDueAt = formatDateForInput(d);
                                            } else if (range.max && form.dueAt) {
                                                const curD = new Date(form.dueAt);
                                                const now = new Date();
                                                if (curD > range.maxDate! || curD < now) {
                                                    newDueAt = range.max;
                                                }
                                            } else if (!form.dueAt && val) {
                                                newDueAt = range.max || formatDateForInput(new Date(Date.now() + 7 * 86400000));
                                            }
                                            setForm(prev => ({
                                                ...prev,
                                                priority: val,
                                                dueAt: newDueAt,
                                            }));
                                            setFormError('');
                                            const msg = validateField('priority', val);
                                            setErrors(prev => ({ ...prev, priority: msg || '', dueAt: '' }));
                                        }}
                                        className={errors.priority ? 'ai-input-error' : ''}
                                    >
                                        <option value="">Select priority</option>
                                        {PRIORITY_LEVELS.map(p => (
                                            <option key={p} value={p}>{p === 'Urgent' ? '🔴' : p === 'High' ? '🟠' : p === 'Medium' ? '🟡' : '🟢'} {p}</option>
                                        ))}
                                    </select>
                                    <FieldErr name="priority" />
                                    {form.priority && (
                                        <span className={`ai-priority-hint ai-priority-${form.priority.toLowerCase()}`}>
                                            {form.priority === 'Urgent' && '🔴 SLA enforced — 24h deadline locked'}
                                            {form.priority === 'High' && '🟠 High Priority — 1 to 2 days deadline only'}
                                            {form.priority === 'Medium' && '🟡 Medium Priority — Up to 1 week (7 days)'}
                                            {form.priority === 'Low' && '🟢 Low Priority — Any future deadline'}
                                        </span>
                                    )}
                                </div>

                                <div className="ai-field">
                                    <label>
                                        Deadline <span className="ai-required">*</span>
                                        {priorityRange.max && !slaLocked && (
                                            <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--teal, #00A99D)', marginLeft: 6 }}>
                                                (Max: {new Date(priorityRange.max).toLocaleDateString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })})
                                            </span>
                                        )}
                                    </label>
                                    <input
                                        type="datetime-local"
                                        value={form.dueAt}
                                        onChange={slaLocked ? undefined : setFormField('dueAt')}
                                        min={priorityRange.min}
                                        max={!initialIntegration ? priorityRange.max : undefined}
                                        readOnly={slaLocked}
                                        className={`${errors.dueAt ? 'ai-input-error' : ''}${slaLocked ? 'ai-sla-locked' : ''}`}
                                        style={slaLocked ? { background: '#fef2f2', cursor: 'not-allowed', opacity: 0.85 } : {}}
                                    />
                                    <FieldErr name="dueAt" />

                                    {/* Quick Pick Buttons */}
                                    {!slaLocked && form.priority && quickPicks.length > 0 && (
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
                                            <span style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 600 }}>Quick pick:</span>
                                            {quickPicks.map(opt => (
                                                <button
                                                    key={opt.label}
                                                    type="button"
                                                    onClick={() => {
                                                        const d = new Date(Date.now() + opt.hours * 3600000);
                                                        setForm(prev => ({ ...prev, dueAt: formatDateForInput(d) }));
                                                        setErrors(prev => ({ ...prev, dueAt: '' }));
                                                    }}
                                                    style={{
                                                        padding: '3px 8px',
                                                        fontSize: 11,
                                                        fontWeight: 600,
                                                        borderRadius: 6,
                                                        border: '1px solid var(--border)',
                                                        background: '#fff',
                                                        color: 'var(--text-primary)',
                                                        cursor: 'pointer',
                                                        transition: 'all 0.15s ease'
                                                    }}
                                                >
                                                    {opt.label}
                                                </button>
                                            ))}
                                        </div>
                                    )}

                                    {slaLocked && (
                                        <span className="ai-sla-badge">
                                            <Lock size={11} /> SLA locked — 24h from creation
                                        </span>
                                    )}
                                </div>
                            </div>

                            {/* Category */}
                            <div className="ai-field">
                                <label>Category <span className="ai-opt">(optional)</span></label>
                                <select value={form.category} onChange={setFormField('category')}>
                                    <option value="">Select category</option>
                                    {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
                                </select>
                            </div>

                            {/* Confidential Toggle */}
                            <div className="ai-field ai-field-full">
                                <label className={`ai-conf-card${form.isConfidential ? ' active' : ''}`}>
                                    <input type="checkbox" checked={form.isConfidential}
                                        onChange={e => setForm(prev => ({ ...prev, isConfidential: e.target.checked }))} />
                                    <div className="ai-conf-body">
                                        <span className="ai-conf-icon"><Lock size={14} /></span>
                                        <span className="ai-conf-title">Confidential Task</span>
                                        {form.isConfidential && <span className="ai-conf-badge">Restricted</span>}
                                        <span className="ai-conf-desc">
                                            {form.isConfidential
                                                ? 'Only Coordinators & Manager can view this task'
                                                : 'Restrict visibility to Coordinators and Manager only'}
                                        </span>
                                    </div>
                                </label>
                            </div>

                            {/* Supporting Document */}
                            <div className="ai-field ai-field-full">
                                <label>Supporting Documents <span className="ai-opt">(optional) — select files</span></label>
                                <input ref={fileInputRef} type="file" multiple accept=".pdf,.docx,.xlsx,.jpg,.jpeg,.png"
                                    onChange={handleFileChange}
                                    style={{ display: supportingFiles.length > 0 ? 'none' : 'block' }}
                                    className="ai-file-input" />
                                {supportingFiles.length > 0 && (
                                    <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 6 }}>
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                            {supportingFiles.map((file, idx) => (
                                                <span key={`${file.name}-${idx}`} className="ai-file-badge">
                                                    ✓ {file.name} ({(file.size / 1024 / 1024).toFixed(1)} MB)
                                                    <button
                                                        onClick={() => setSupportingFiles(supportingFiles.filter((_, i) => i !== idx))}
                                                        className="ai-file-remove"
                                                        aria-label={`Remove ${file.name}`}
                                                    >
                                                        <X size={12} />
                                                    </button>
                                                </span>
                                            ))}
                                        </div>
                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 2 }}>
                                            <button
                                                type="button"
                                                onClick={() => fileInputRef.current?.click()}
                                                style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '5px 12px', fontSize: 12, fontWeight: 600, color: 'var(--primary, #0284c7)', background: 'rgba(2, 132, 199, 0.08)', border: '1px dashed rgba(2, 132, 199, 0.4)', borderRadius: 6, cursor: 'pointer' }}
                                            >
                                                <Plus size={13} /> Upload more
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setSupportingFiles([]);
                                                    if (fileInputRef.current) fileInputRef.current.value = '';
                                                }}
                                                style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#ee5d50', padding: 4, fontSize: 11, fontWeight: 600 }}
                                            >
                                                Clear all
                                            </button>
                                        </div>
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>

                    {/* SECTION 1.5: DMS Delivery & Dispatch Details (shown for standard tasks or DMS Pre-Delivery integration) */}
                    {(!initialIntegration || initialIntegration.source === 'dms_pre_delivery') && (
                        <div className="ai-card" data-testid="dms-integration-section" style={{ border: enableDelivery ? '1.5px solid var(--primary, #0284c7)' : '1px solid var(--border, #e2e8f0)', background: enableDelivery ? 'rgba(2, 132, 199, 0.02)' : 'var(--bg-card, #ffffff)' }}>
                            <div className="ai-card-header" style={{ justifyContent: 'space-between' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                    <Truck size={18} color="var(--primary, #0284c7)" />
                                    <h3>Require Delivery via DMS (Auto-Generate Waybill)</h3>
                                </div>
                                <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', margin: 0, fontWeight: 600, fontSize: 13, color: 'var(--primary, #0284c7)' }}>
                                    <input
                                        type="checkbox"
                                        checked={enableDelivery}
                                        onChange={e => {
                                            const checked = e.target.checked;
                                            setEnableDelivery(checked);
                                            if (checked && !deliveryForm.packageDescription) {
                                                setDeliveryForm(prev => ({ ...prev, packageDescription: form.taskTitle }));
                                            }
                                        }}
                                    />
                                    <span>{enableDelivery ? 'Enabled' : 'Enable Delivery'}</span>
                                </label>
                            </div>
                            <p className="ai-card-desc">
                                When enabled, completing and approving this task will automatically dispatch a delivery order to the Delivery Management System (DMS) and generate an official Waybill.
                            </p>

                            {dmsMeta?.isHistoricalDeadline && (
                                <div style={{ marginTop: 8, marginBottom: 8, padding: '8px 12px', borderRadius: 8, background: 'rgba(245, 158, 11, 0.08)', border: '1px solid rgba(245, 158, 11, 0.35)', fontSize: 12, color: '#92400e' }}>
                                    Original DMS expected delivery ({dmsMeta.originalExpectedDelivery}) was in the past and has been adjusted to a valid future SLA deadline.
                                </div>
                            )}

                            {enableDelivery && (
                                <div className="ai-form-grid" style={{ marginTop: 12 }}>
                                    {dmsMeta && (
                                        <div className="ai-field-row" style={{ gridColumn: '1 / -1', background: '#f8fafc', padding: 10, borderRadius: 8, border: '1px solid #e2e8f0' }}>
                                            <div className="ai-field">
                                                <label>DMS Waybill No.</label>
                                                <input value={dmsMeta.dmsWaybillNo || '—'} readOnly tabIndex={-1} style={{ background: '#f1f5f9', fontWeight: 600 }} />
                                            </div>
                                            <div className="ai-field">
                                                <label>DMS Status</label>
                                                <div style={{ display: 'flex', alignItems: 'center', minHeight: 38 }}>
                                                    <span
                                                        data-testid="dms-status-pill"
                                                        style={{
                                                            display: 'inline-flex',
                                                            alignItems: 'center',
                                                            padding: '4px 10px',
                                                            borderRadius: 9999,
                                                            fontSize: 12,
                                                            fontWeight: 700,
                                                            background: 'rgba(2, 132, 199, 0.1)',
                                                            color: '#0369a1',
                                                            border: '1px solid rgba(2, 132, 199, 0.25)',
                                                        }}
                                                    >
                                                        {dmsMeta.dmsStatus || '—'}
                                                    </span>
                                                </div>
                                            </div>
                                            <div className="ai-field">
                                                <label>Task Type</label>
                                                <input value={dmsMeta.taskType || '—'} readOnly tabIndex={-1} style={{ background: '#f1f5f9' }} />
                                            </div>
                                            <div className="ai-field">
                                                <label>Package Type</label>
                                                <input value={dmsMeta.packageType || '—'} readOnly tabIndex={-1} style={{ background: '#f1f5f9' }} />
                                            </div>
                                            <div className="ai-field">
                                                <label>Weight</label>
                                                <input
                                                    value={dmsMeta.weight ? (/kg$/i.test(String(dmsMeta.weight).trim()) ? String(dmsMeta.weight).trim() : `${String(dmsMeta.weight).trim()} kg`) : '—'}
                                                    readOnly
                                                    tabIndex={-1}
                                                    style={{ background: '#f1f5f9' }}
                                                />
                                            </div>
                                            <div className="ai-field">
                                                <label>Item Count</label>
                                                <input value={dmsMeta.itemCount !== undefined && dmsMeta.itemCount !== null ? `${dmsMeta.itemCount} item(s)` : '—'} readOnly tabIndex={-1} style={{ background: '#f1f5f9' }} />
                                            </div>
                                            {dmsMeta.courierFullName && (
                                                <div className="ai-field">
                                                    <label>DMS Assigned Courier</label>
                                                    <input value={dmsMeta.courierFullName} readOnly tabIndex={-1} style={{ background: '#f1f5f9' }} />
                                                </div>
                                            )}
                                        </div>
                                    )}
                                    <div className="ai-field-row">
                                        <div className="ai-field">
                                            <label>Recipient Full Name <span className="ai-required">*</span></label>
                                            <input
                                                value={deliveryForm.recipientName}
                                                onChange={e => setDeliveryForm(prev => ({ ...prev, recipientName: e.target.value }))}
                                                placeholder="e.g. Engr. Roberto Cruz"
                                            />
                                        </div>
                                        <div className="ai-field">
                                            <label>Recipient Contact Number <span className="ai-required">*</span></label>
                                            <input
                                                value={deliveryForm.recipientContact}
                                                onChange={e => setDeliveryForm(prev => ({ ...prev, recipientContact: e.target.value }))}
                                                placeholder="e.g. 09171234567"
                                            />
                                        </div>
                                    </div>

                                    <div className="ai-field-row">
                                        <div className="ai-field">
                                            <label>Area / City</label>
                                            <input
                                                value={deliveryForm.area}
                                                onChange={e => setDeliveryForm(prev => ({ ...prev, area: e.target.value }))}
                                                placeholder="e.g. Taguig, Makati"
                                            />
                                        </div>
                                        <div className="ai-field">
                                            <label>Sender / Pickup Address <span className="ai-opt">(optional)</span></label>
                                            <input
                                                value={deliveryForm.senderAddress}
                                                onChange={e => setDeliveryForm(prev => ({ ...prev, senderAddress: e.target.value }))}
                                                placeholder="e.g. STARS Operations Office"
                                            />
                                        </div>
                                    </div>

                                    <div className="ai-field ai-field-full">
                                        <label>Delivery Destination Address <span className="ai-required">*</span></label>
                                        <textarea
                                            rows={2}
                                            value={deliveryForm.deliveryAddress}
                                            onChange={e => setDeliveryForm(prev => ({ ...prev, deliveryAddress: e.target.value }))}
                                            placeholder="e.g. Tower 2, High Street South, Bonifacio Global City, Taguig"
                                        />
                                    </div>

                                    <div className="ai-field-row">
                                        <div className="ai-field">
                                            <label>Package Description <span className="ai-opt">(optional)</span></label>
                                            <input
                                                value={deliveryForm.packageDescription}
                                                onChange={e => setDeliveryForm(prev => ({ ...prev, packageDescription: e.target.value }))}
                                                placeholder="e.g. Confidential Project Dossier"
                                            />
                                        </div>
                                        <div className="ai-field">
                                            <label>Courier Employee ID <span className="ai-opt">(optional)</span></label>
                                            <input
                                                value={deliveryForm.courierEmployeeId}
                                                onChange={e => setDeliveryForm(prev => ({ ...prev, courierEmployeeId: e.target.value }))}
                                                placeholder="e.g. DRV-001"
                                            />
                                        </div>
                                    </div>

                                    <div className="ai-field ai-field-full">
                                        <label>Special Instructions <span className="ai-opt">(optional notes for DMS courier)</span></label>
                                        <input
                                            value={deliveryForm.specialInstructions}
                                            onChange={e => setDeliveryForm(prev => ({ ...prev, specialInstructions: e.target.value }))}
                                            placeholder="e.g. Fragile documents, call recipient upon arrival"
                                        />
                                    </div>
                                </div>
                            )}
                        </div>
                    )}

                    {/* SECTION 1.5 (FOMS Endorsement): FOMS Invoice Endorsement Details */}
                    {initialIntegration?.source === 'foms_endorsement' && (
                        <div className="ai-card" data-testid="foms-endorsement-integration-section" style={{ border: includeEndorsementDetails ? '1.5px solid var(--primary, #00A99D)' : '1px solid var(--border, #e2e8f0)', background: includeEndorsementDetails ? 'rgba(0, 169, 157, 0.02)' : 'var(--bg-card, #ffffff)' }}>
                            <div className="ai-card-header" style={{ justifyContent: 'space-between' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                    <FileCheck size={18} color="var(--primary, #00A99D)" />
                                    <h3>FOMS Endorsement Details</h3>
                                </div>
                                <span style={{ fontSize: 11, background: 'rgba(0, 169, 157, 0.12)', color: '#007a71', padding: '3px 8px', borderRadius: 6, fontWeight: 700 }}>
                                    Synced from FOMS
                                </span>
                            </div>
                            <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontWeight: 600, fontSize: 13, color: 'var(--text-primary)', margin: '4px 0 4px 0' }}>
                                <input
                                    type="checkbox"
                                    checked={includeEndorsementDetails}
                                    onChange={(e) => setIncludeEndorsementDetails(e.target.checked)}
                                />
                                <span>Include Endorsement Details from FOMS (Auto-Sync to FOMS)</span>
                            </label>
                            <p className="ai-card-desc">
                                Pre-filled invoice, billing, and client receiving details synced from the FOMS team.
                            </p>

                            {includeEndorsementDetails && (
                                <div className="ai-form-grid" style={{ marginTop: 12 }}>
                                    <div className="ai-field-row">
                                        <div className="ai-field">
                                            <label>Invoice Number</label>
                                            <input value={endorsementDetails.invoiceNumber} readOnly tabIndex={-1} style={{ background: '#f8fafc', fontWeight: 600 }} />
                                        </div>
                                        <div className="ai-field">
                                            <label>Invoice Amount</label>
                                            <input
                                                value={endorsementDetails.amount}
                                                onChange={(e) => setEndorsementDetails(prev => ({ ...prev, amount: e.target.value }))}
                                            />
                                        </div>
                                    </div>
                                    <div className="ai-field-row">
                                        <div className="ai-field">
                                            <label>Client Name</label>
                                            <input value={endorsementDetails.clientName} readOnly tabIndex={-1} style={{ background: '#f8fafc' }} />
                                        </div>
                                        <div className="ai-field">
                                            <label>Billing Date</label>
                                            <input
                                                type="date"
                                                value={endorsementDetails.billingDate}
                                                onChange={(e) => setEndorsementDetails(prev => ({ ...prev, billingDate: e.target.value }))}
                                            />
                                        </div>
                                    </div>
                                    <div className="ai-field-row">
                                        <div className="ai-field">
                                            <label>Due Date</label>
                                            <input
                                                type="date"
                                                value={endorsementDetails.dueDate}
                                                onChange={(e) => setEndorsementDetails(prev => ({ ...prev, dueDate: e.target.value }))}
                                            />
                                        </div>
                                        <div className="ai-field">
                                            <label>Payment Terms</label>
                                            <input
                                                value={endorsementDetails.dueTerms}
                                                onChange={(e) => setEndorsementDetails(prev => ({ ...prev, dueTerms: e.target.value }))}
                                            />
                                        </div>
                                    </div>
                                    <div className="ai-field-row">
                                        <div className="ai-field">
                                            <label>Contact Person</label>
                                            <input
                                                value={endorsementDetails.contactPerson}
                                                onChange={(e) => setEndorsementDetails(prev => ({ ...prev, contactPerson: e.target.value }))}
                                                placeholder="Client Finance Representative"
                                            />
                                        </div>
                                        <div className="ai-field">
                                            <label>Contact Number</label>
                                            <input
                                                value={endorsementDetails.contactNumber}
                                                onChange={(e) => setEndorsementDetails(prev => ({ ...prev, contactNumber: e.target.value }))}
                                                placeholder="N/A"
                                            />
                                        </div>
                                    </div>
                                    <div className="ai-field ai-field-full">
                                        <label>Client Email</label>
                                        <input
                                            value={endorsementDetails.email}
                                            onChange={(e) => setEndorsementDetails(prev => ({ ...prev, email: e.target.value }))}
                                            placeholder="N/A"
                                        />
                                    </div>
                                    <div className="ai-field ai-field-full">
                                        <label>Invoice Document</label>
                                        {/^https?:\/\//i.test(endorsementDetails.documentUrl || '') || (endorsementDetails.documentUrl || '').startsWith('/') ? (
                                            <div
                                                data-testid="endorsement-pdf-card"
                                                style={{
                                                    display: 'flex',
                                                    alignItems: 'center',
                                                    justifyContent: 'space-between',
                                                    gap: 8,
                                                    padding: '7px 10px',
                                                    borderRadius: 8,
                                                    border: '1px solid #cbd5e1',
                                                    background: '#ffffff',
                                                    minHeight: 38,
                                                }}
                                            >
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                                                    <FileText size={15} color="#00A99D" style={{ flexShrink: 0 }} />
                                                    <span
                                                        style={{
                                                            fontSize: 12.5,
                                                            fontWeight: 600,
                                                            color: 'var(--text-primary, #0f172a)',
                                                            overflow: 'hidden',
                                                            textOverflow: 'ellipsis',
                                                            whiteSpace: 'nowrap',
                                                        }}
                                                        title={endorsementDetails.documentUrl}
                                                    >
                                                        {`${endorsementDetails.invoiceNumber || 'Invoice'}.pdf`}
                                                    </span>
                                                    <span style={{ fontSize: 10, fontWeight: 700, padding: '1px 6px', borderRadius: 4, background: '#fee2e2', color: '#b91c1c', flexShrink: 0 }}>
                                                        PDF
                                                    </span>
                                                </div>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                                                    <button
                                                        type="button"
                                                        data-testid="endorsement-pdf-preview-btn"
                                                        onClick={() => { void handleToggleInvoicePdfPreview(); }}
                                                        disabled={loadingInvoicePdf}
                                                        style={{
                                                            display: 'inline-flex',
                                                            alignItems: 'center',
                                                            gap: 4,
                                                            padding: '4px 8px',
                                                            fontSize: 11.5,
                                                            fontWeight: 600,
                                                            borderRadius: 6,
                                                            border: '1px solid #cbd5e1',
                                                            background: showInvoicePdfPreview ? '#e0f2fe' : '#f8fafc',
                                                            color: '#0369a1',
                                                            cursor: loadingInvoicePdf ? 'wait' : 'pointer',
                                                        }}
                                                    >
                                                        {loadingInvoicePdf ? <Loader2 size={12} className="spin" /> : <Eye size={12} />}
                                                        {showInvoicePdfPreview ? 'Hide' : 'Preview'}
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => { void handleDownloadInvoicePdf(); }}
                                                        disabled={loadingInvoicePdf}
                                                        data-testid="endorsement-pdf-download-btn"
                                                        style={{
                                                            display: 'inline-flex',
                                                            alignItems: 'center',
                                                            gap: 4,
                                                            padding: '4px 8px',
                                                            fontSize: 11.5,
                                                            fontWeight: 600,
                                                            borderRadius: 6,
                                                            border: '1px solid #00A99D',
                                                            background: '#00A99D',
                                                            color: '#ffffff',
                                                            cursor: loadingInvoicePdf ? 'wait' : 'pointer',
                                                        }}
                                                    >
                                                        <Download size={12} /> Download
                                                    </button>
                                                </div>
                                            </div>
                                        ) : (
                                            <input
                                                value={endorsementDetails.documentUrl || 'Attached in FOMS'}
                                                readOnly
                                                tabIndex={-1}
                                                style={{ background: '#f1f5f9' }}
                                            />
                                        )}
                                    </div>
                                    {showInvoicePdfPreview && (/^https?:\/\//i.test(endorsementDetails.documentUrl || '') || (endorsementDetails.documentUrl || '').startsWith('/')) && (
                                        <div
                                            data-testid="endorsement-pdf-preview-frame"
                                            style={{
                                                gridColumn: '1 / -1',
                                                border: '1px solid #cbd5e1',
                                                borderRadius: 8,
                                                overflow: 'hidden',
                                                background: '#f8fafc',
                                            }}
                                        >
                                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '6px 12px', borderBottom: '1px solid #e2e8f0', background: '#ffffff' }}>
                                                <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-primary)' }}>
                                                    PDF Preview — {endorsementDetails.invoiceNumber || 'Invoice Document'}
                                                </span>
                                                <button
                                                    type="button"
                                                    onClick={() => setShowInvoicePdfPreview(false)}
                                                    style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: '#64748b' }}
                                                    aria-label="Close PDF preview"
                                                >
                                                    <X size={14} />
                                                </button>
                                            </div>
                                            {resolvedInvoicePdf?.notice && (
                                                <div
                                                    data-testid="endorsement-pdf-unavailable-notice"
                                                    style={{
                                                        display: 'flex',
                                                        alignItems: 'center',
                                                        gap: 8,
                                                        padding: '8px 12px',
                                                        background: '#fffbeb',
                                                        borderBottom: '1px solid #fde68a',
                                                        color: '#92400e',
                                                        fontSize: 12,
                                                        fontWeight: 500,
                                                    }}
                                                >
                                                    <AlertCircle size={14} style={{ flexShrink: 0, color: '#d97706' }} />
                                                    <span>{resolvedInvoicePdf.notice}</span>
                                                </div>
                                            )}
                                            {loadingInvoicePdf || !resolvedInvoicePdf ? (
                                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, height: 180, color: '#64748b', fontSize: 13 }}>
                                                    <Loader2 size={16} className="spin" /> Loading invoice PDF…
                                                </div>
                                            ) : (
                                                <iframe
                                                    src={resolvedInvoicePdf.blobUrl}
                                                    title={`Invoice PDF Preview ${endorsementDetails.invoiceNumber || ''}`}
                                                    style={{ width: '100%', height: 380, border: 'none', display: 'block' }}
                                                />
                                            )}
                                        </div>
                                    )}
                                    <div className="ai-field ai-field-full">
                                        <label>Client Delivery Address</label>
                                        <textarea
                                            rows={2}
                                            value={endorsementDetails.address}
                                            onChange={(e) => setEndorsementDetails(prev => ({ ...prev, address: e.target.value }))}
                                            placeholder="Client Office Address"
                                        />
                                    </div>
                                    <div className="ai-field ai-field-full">
                                        <label>Endorsement Remarks / Instructions</label>
                                        <textarea
                                            rows={2}
                                            value={endorsementDetails.remarks}
                                            onChange={(e) => setEndorsementDetails(prev => ({ ...prev, remarks: e.target.value }))}
                                            placeholder="Optional receiving/endorsement instructions from FOMS..."
                                        />
                                    </div>
                                </div>
                            )}
                        </div>
                    )}

                    {/* SECTION 1.5 (FOMS Liquidation): FOMS Liquidation Details */}
                    {initialIntegration?.source === 'foms_liquidation' && liquidationMeta && (
                        <div className="ai-card" data-testid="foms-liquidation-integration-section" style={{ border: '1.5px solid var(--primary, #00A99D)', background: 'rgba(0, 169, 157, 0.02)' }}>
                            <div className="ai-card-header" style={{ justifyContent: 'space-between' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                    <Receipt size={18} color="var(--primary, #00A99D)" />
                                    <h3>FOMS Liquidation Details</h3>
                                </div>
                                <span style={{ fontSize: 11, background: 'rgba(0, 169, 157, 0.12)', color: '#007a71', padding: '3px 8px', borderRadius: 6, fontWeight: 700 }}>
                                    From FOMS
                                </span>
                            </div>
                            <p className="ai-card-desc">
                                Pre-filled liquidation breakdown and expense remarks synced from FOMS.
                            </p>

                            <div className="ai-form-grid" style={{ marginTop: 12 }}>
                                <div className="ai-field ai-field-full">
                                    <label>Request ID</label>
                                    <input value={liquidationMeta.requestId} readOnly tabIndex={-1} style={{ background: '#f8fafc', fontWeight: 600 }} />
                                </div>
                                <div className="ai-field-row">
                                    <div className="ai-field">
                                        <label>Requester</label>
                                        <input value={liquidationMeta.requesterLabel} readOnly tabIndex={-1} style={{ background: '#f8fafc' }} />
                                    </div>
                                    <div className="ai-field">
                                        <label>Liquidation Status</label>
                                        <input value={liquidationMeta.liquidationStatus} readOnly tabIndex={-1} style={{ background: '#f8fafc' }} />
                                    </div>
                                </div>
                                <div className="ai-field-row" style={{ gridTemplateColumns: '1fr 1fr 1fr' }}>
                                    <div className="ai-field">
                                        <label>Total Liquidated</label>
                                        <input value={liquidationMeta.totalLiquidatedFormatted} readOnly tabIndex={-1} style={{ background: '#f8fafc', fontWeight: 600 }} />
                                    </div>
                                    <div className="ai-field">
                                        <label>Leftover Cash</label>
                                        <input value={liquidationMeta.leftoverCashFormatted} readOnly tabIndex={-1} style={{ background: '#f8fafc' }} />
                                    </div>
                                    <div className="ai-field">
                                        <label>Reimbursement Due</label>
                                        <input value={liquidationMeta.reimbursementDueFormatted} readOnly tabIndex={-1} style={{ background: '#f8fafc' }} />
                                    </div>
                                </div>
                                <div className="ai-field ai-field-full">
                                    <label>Correction Reason</label>
                                    <input value={liquidationMeta.correctionReason} readOnly tabIndex={-1} style={{ background: '#f8fafc' }} />
                                </div>
                                <div className="ai-field ai-field-full">
                                    <label>Purpose</label>
                                    <input value={liquidationMeta.purpose} readOnly tabIndex={-1} style={{ background: '#f8fafc' }} />
                                </div>
                                <div className="ai-field ai-field-full">
                                    <label>Expense Summary</label>
                                    <input value={liquidationMeta.expenseSummary} readOnly tabIndex={-1} style={{ background: '#f8fafc' }} />
                                </div>
                                <div className="ai-field ai-field-full">
                                    <label>Supporting Notes / Receipt Remarks</label>
                                    <textarea rows={2} value={liquidationMeta.supportingNotes} readOnly tabIndex={-1} style={{ background: '#f8fafc' }} />
                                </div>
                            </div>
                        </div>
                    )}

                    {/* SECTION 1.5 (FOMS Collection): FOMS Collection Details */}
                    {initialIntegration?.source === 'foms_collection' && collectionMeta && (
                        <div className="ai-card" data-testid="foms-collection-integration-section" style={{ border: '1.5px solid var(--primary, #00A99D)', background: 'rgba(0, 169, 157, 0.02)' }}>
                            <div className="ai-card-header" style={{ justifyContent: 'space-between' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                    <Receipt size={18} color="var(--primary, #00A99D)" />
                                    <h3>FOMS Collection Details</h3>
                                </div>
                                <span style={{ fontSize: 11, background: 'rgba(0, 169, 157, 0.12)', color: '#007a71', padding: '3px 8px', borderRadius: 6, fontWeight: 700 }}>
                                    From FOMS
                                </span>
                            </div>
                            <p className="ai-card-desc">
                                Pre-filled overdue invoice breakdown and client contact details synced from FOMS.
                            </p>

                            <div className="ai-form-grid" style={{ marginTop: 12 }}>
                                <div className="ai-field-row">
                                    <div className="ai-field">
                                        <label>Invoice Number</label>
                                        <input value={collectionMeta.invoiceNumber} readOnly tabIndex={-1} style={{ background: '#f8fafc', fontWeight: 600 }} />
                                    </div>
                                    <div className="ai-field">
                                        <label>Due Date</label>
                                        <input value={collectionMeta.dueDate} readOnly tabIndex={-1} style={{ background: '#f8fafc' }} />
                                    </div>
                                </div>
                                <div className="ai-field-row">
                                    <div className="ai-field">
                                        <label>Amount Due</label>
                                        <input value={collectionMeta.amountDueFormatted} readOnly tabIndex={-1} style={{ background: '#f8fafc', fontWeight: 600 }} />
                                    </div>
                                    <div className="ai-field">
                                        <label>Aging Status</label>
                                        <input value={collectionMeta.agingDisplay} readOnly tabIndex={-1} style={{ background: '#f8fafc' }} />
                                    </div>
                                </div>
                                <div className="ai-field ai-field-full">
                                    <label>Client Account</label>
                                    <input value={collectionMeta.clientAccount} readOnly tabIndex={-1} style={{ background: '#f8fafc' }} />
                                </div>
                                <div className="ai-field-row">
                                    <div className="ai-field">
                                        <label>Contact</label>
                                        <input value={collectionMeta.contactDisplay} readOnly tabIndex={-1} style={{ background: '#f8fafc' }} />
                                    </div>
                                    <div className="ai-field">
                                        <label>Email</label>
                                        <input value={collectionMeta.email} readOnly tabIndex={-1} style={{ background: '#f8fafc' }} />
                                    </div>
                                </div>
                                <div className="ai-field ai-field-full">
                                    <label>Address</label>
                                    <input value={collectionMeta.address} readOnly tabIndex={-1} style={{ background: '#f8fafc' }} />
                                </div>
                                <div className="ai-field ai-field-full">
                                    <label>Remarks</label>
                                    <textarea rows={2} value={collectionMeta.remarks} readOnly tabIndex={-1} style={{ background: '#f8fafc' }} />
                                </div>
                            </div>
                        </div>
                    )}

                    {/* SECTION 1.5 (FOMS Client Account): Linked Client Account (FOMS Reference) */}
                    {initialIntegration?.source === 'foms_client' && (
                        <div
                            className="ai-card"
                            data-testid="foms-client-integration-section"
                            style={{
                                border: isSelectedFomsClientInactive ? '1.5px solid #ef4444' : '1.5px solid var(--primary, #00A99D)',
                                background: 'rgba(0, 169, 157, 0.02)',
                            }}
                        >
                            <div className="ai-card-header" style={{ justifyContent: 'space-between' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                    <Building2 size={18} color="var(--primary, #00A99D)" />
                                    <h3>Linked Client Account (FOMS Reference)</h3>
                                </div>
                                <span style={{ fontSize: 11, background: 'rgba(0, 169, 157, 0.12)', color: '#007a71', padding: '3px 8px', borderRadius: 6, fontWeight: 700 }}>
                                    Synced from FOMS
                                </span>
                            </div>

                            {isSelectedFomsClientInactive && (
                                <div className="client-inactive-error-banner" data-testid="client-inactive-error" role="alert" style={{ marginBottom: 12 }}>
                                    <AlertCircle size={18} style={{ flexShrink: 0 }} />
                                    <span>Client account is inactive in FOMS. Tasks cannot be created for inactive accounts.</span>
                                </div>
                            )}

                            <div className="ai-form-grid">
                                <div className="ai-field ai-field-full">
                                    <label>Client Account</label>
                                    <select
                                        data-testid="client-selector"
                                        value={selectedClientId}
                                        onChange={(e) => {
                                            setSelectedClientId(e.target.value);
                                            const matched = fomsClients.find(c => c.clientAccountId === e.target.value);
                                            if (matched) {
                                                setForm(prev => ({
                                                    ...prev,
                                                    taskTitle: `[${prev.category || 'Invoice Endorsement'}] ${matched.clientName}`,
                                                }));
                                            }
                                        }}
                                    >
                                        <option value="">-- None / General Operational Task --</option>
                                        {fomsClients.map(c => {
                                            const inactive = String(c.status).toLowerCase() === 'inactive';
                                            return (
                                                <option key={c.clientAccountId} value={c.clientAccountId}>
                                                    {c.clientAccountId} - {c.clientName} {inactive ? '[Inactive - FOMS]' : '(Active)'}
                                                </option>
                                            );
                                        })}
                                    </select>
                                </div>

                                {selectedFomsClient && (
                                    <div className="ai-field-row" style={{ gridColumn: '1 / -1', background: '#f8fafc', padding: 10, borderRadius: 8, border: '1px solid #e2e8f0' }}>
                                        <div className="ai-field">
                                            <label>Account Status</label>
                                            <input value={selectedFomsClient.status} readOnly tabIndex={-1} style={{ background: '#f1f5f9', fontWeight: 600 }} />
                                        </div>
                                        <div className="ai-field">
                                            <label>Account Handler</label>
                                            <input value={getAccountHandlerLabel(selectedFomsClient)} readOnly tabIndex={-1} style={{ background: '#f1f5f9' }} />
                                        </div>
                                        <div className="ai-field">
                                            <label>Contact Person</label>
                                            <input
                                                value={`${selectedFomsClient.contactPerson || 'N/A'}${selectedFomsClient.contactNumber ? ` (${selectedFomsClient.contactNumber})` : ''}`}
                                                readOnly
                                                tabIndex={-1}
                                                style={{ background: '#f1f5f9' }}
                                            />
                                        </div>
                                        <div className="ai-field">
                                            <label>Client Email</label>
                                            <input value={selectedFomsClient.email || 'N/A'} readOnly tabIndex={-1} style={{ background: '#f1f5f9' }} />
                                        </div>
                                    </div>
                                )}
                            </div>
                        </div>
                    )}

                    {/* SECTION 2: Cascading Assignment Hierarchy (Right Column) */}
                </div>

                <div className="ai-creation-side">
                    <div className="ai-card">
                        <div className="ai-card-header">
                            <Briefcase size={18} color="var(--primary, #00A99D)" />
                            <h3>Task Assignment Routing</h3>
                        </div>
                        <p className="ai-card-desc">
                            Select the Department, Team, and optional Single Employee. You can assign to an entire department, a whole team, or drill down to a specific employee.
                        </p>

                        <div className="ai-cascade-container">
                            {/* Step A: Department Selection */}
                            <div className={`ai-cascade-card ${selectedDepartmentId ? 'active' : ''}`}>
                                <div className="ai-cascade-header">
                                    <span className="ai-cascade-title">
                                        <Building size={14} color="var(--teal, #00A99D)" /> 1. Select Department
                                    </span>
                                    {selectedDepartmentId ? (
                                        <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--teal, #00A99D)' }}>
                                            {selectedDepartment?.employeeCount} Staff
                                        </span>
                                    ) : (
                                        <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>
                                            Company-Wide
                                        </span>
                                    )}
                                </div>
                                <select
                                    value={selectedDepartmentId}
                                    onChange={e => {
                                        const newDept = e.target.value;
                                        setSelectedDepartmentId(newDept);
                                        setSelectedTeamId('');
                                        setSelectedEmployeeId('');
                                        setErrors(prev => ({ ...prev, destination: '' }));
                                    }}
                                    style={{
                                        padding: '9px 12px',
                                        borderRadius: 8,
                                        border: '1.5px solid var(--border, #e2e8f0)',
                                        background: 'var(--bg-surface, #fff)',
                                        color: 'var(--text-primary, #1e293b)',
                                        fontSize: 13,
                                        fontWeight: 500,
                                        outline: 'none',
                                        cursor: 'pointer'
                                    }}
                                >
                                    <option value="">All Departments (Company-Wide)</option>
                                    {filterHierarchyDepartments(departments).map(d => (
                                        <option key={d.departmentId} value={d.departmentId}>
                                            {d.name} ({d.employeeCount} employees) {d.code ? `[${d.code}]` : ''}
                                        </option>
                                    ))}
                                </select>
                            </div>

                            {/* Step B: Team Selection */}
                            <div className={`ai-cascade-card ${selectedTeamId ? 'active' : ''}`}>
                                <div className="ai-cascade-header">
                                    <span className="ai-cascade-title">
                                        <Users size={14} color="var(--teal, #00A99D)" /> 2. Select Team <span style={{ textTransform: 'none', fontWeight: 500, color: 'var(--text-secondary)', fontSize: 11 }}>(Optional)</span>
                                    </span>
                                    {selectedTeamId && (
                                        <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--teal, #00A99D)' }}>
                                            {selectedTeam?.memberCount} Members
                                        </span>
                                    )}
                                </div>
                                <select
                                    value={selectedTeamId}
                                    onChange={e => {
                                        const newTeam = e.target.value;
                                        setSelectedTeamId(newTeam);
                                        setSelectedEmployeeId('');
                                        setErrors(prev => ({ ...prev, destination: '' }));
                                    }}
                                    style={{
                                        padding: '9px 12px',
                                        borderRadius: 8,
                                        border: '1.5px solid var(--border, #e2e8f0)',
                                        background: 'var(--bg-surface, #fff)',
                                        color: 'var(--text-primary, #1e293b)',
                                        fontSize: 13,
                                        fontWeight: 500,
                                        outline: 'none',
                                        cursor: 'pointer'
                                    }}
                                >
                                    <option value="">
                                        {selectedDepartmentId ? 'Entire Department (All Teams)' : 'All Teams / Entire Organization'}
                                    </option>
                                    {availableTeamsForDept.map(t => (
                                        <option key={t.teamId} value={t.teamId}>
                                            {t.teamName} ({t.memberCount} members) {t.departmentName ? `• ${t.departmentName}` : ''}
                                        </option>
                                    ))}
                                </select>
                            </div>

                            {/* Step C: Single Employee Selection */}
                            <div className={`ai-cascade-card ${selectedEmployeeId ? 'active' : ''}`}>
                                <div className="ai-cascade-header" style={{ flexWrap: 'wrap', gap: 6 }}>
                                    <span className="ai-cascade-title">
                                        <UserCircle2 size={13} color="var(--teal, #00A99D)" style={{ flexShrink: 0 }} /> 3. Assign Employee <span style={{ textTransform: 'none', fontWeight: 500, color: 'var(--text-secondary)', fontSize: 10.5 }}>(Optional)</span>
                                    </span>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                                        <button
                                            type="button"
                                            className="ai-suitability-trigger-btn"
                                            onClick={handleEvaluateSuitability}
                                            disabled={aiLoading}
                                            title="Evaluate employee suitability with AI"
                                            style={{
                                                display: 'inline-flex',
                                                alignItems: 'center',
                                                gap: 4,
                                                padding: '4px 9px',
                                                fontSize: 11,
                                                fontWeight: 600,
                                                color: '#ffffff',
                                                background: 'var(--teal, #00A99D)',
                                                border: 'none',
                                                borderRadius: 6,
                                                whiteSpace: 'nowrap',
                                                flexShrink: 0,
                                                cursor: aiLoading ? 'not-allowed' : 'pointer',
                                            }}
                                        >
                                            {aiLoading ? (
                                                <>
                                                    <Loader2 size={12} className="ai-spin" style={{ flexShrink: 0 }} />
                                                    <span>Evaluating...</span>
                                                </>
                                            ) : (
                                                <>
                                                    <Zap size={12} style={{ flexShrink: 0 }} />
                                                    <span>Evaluate Suitability</span>
                                                </>
                                            )}
                                        </button>
                                        {selectedEmployeeId && (
                                            <button
                                                type="button"
                                                onClick={() => setSelectedEmployeeId('')}
                                                style={{ background: 'none', border: 'none', color: '#0284c7', fontSize: 11, fontWeight: 700, cursor: 'pointer' }}
                                            >
                                                Clear Employee (Assign to Team/Dept)
                                            </button>
                                        )}
                                    </div>
                                </div>

                                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 4, flexWrap: 'wrap' }}>
                                    <div className="ai-emp-search" style={{ flex: '0 1 320px', maxWidth: 320, width: '100%' }}>
                                        <Search size={14} className="ai-search-icon" />
                                        <input
                                            type="text"
                                            placeholder="Search employee name or role to assign..."
                                            value={employeeSearch}
                                            onChange={e => setEmployeeSearch(e.target.value)}
                                        />
                                        {loadingEmployees && <Loader2 size={14} className="ai-spin" />}
                                    </div>
                                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 10, fontWeight: 700, color: 'var(--status-active)', whiteSpace: 'nowrap' }}>
                                        <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--status-active)', display: 'inline-block' }} />
                                        {filteredEmployees.length} Available
                                    </span>
                                </div>

                                {aiError && (
                                    <div className="ai-error-banner" style={{ margin: '6px 0', padding: '6px 10px', fontSize: 11, display: 'flex', alignItems: 'center', gap: 6 }}>
                                        <AlertCircle size={13} />
                                        <span>{aiError}</span>
                                    </div>
                                )}

                                {/* Employee list */}
                                {loadingEmployees ? (
                                    <div className="ai-emp-loading" style={{ marginTop: 8 }}>
                                        {[1, 2, 3].map(i => <div key={i} className="ai-skeleton-row" />)}
                                    </div>
                                ) : filteredEmployees.length > 0 ? (
                                    <div className="ai-emp-list" style={{ maxHeight: 380, overflowY: 'auto', marginTop: 8 }}>
                                        {/* Option to keep scope as Whole Team or Whole Dept */}
                                        <div
                                            className={`ai-emp-row${!selectedEmployeeId ? ' selected' : ''}`}
                                            onClick={() => setSelectedEmployeeId('')}
                                            style={{ borderStyle: 'dashed' }}
                                        >
                                            <div className="ai-emp-row-main" style={{ alignItems: 'center' }}>
                                                <input type="radio" name="ai-emp" checked={!selectedEmployeeId} onChange={() => { }} />
                                                <div className="ai-emp-avatar" style={{ background: '#f1f5f9', color: '#64748b' }}>
                                                    {selectedTeamId ? <Users size={16} /> : <Building size={16} />}
                                                </div>
                                                <div className="ai-emp-info">
                                                    <span className="ai-emp-name" style={{ fontWeight: 600 }}>
                                                        {selectedTeamId ? 'Assign to Whole Team (All Members)' : (selectedDepartmentId ? 'Assign to Entire Department' : 'Assign to All Departments (Company-Wide)')}
                                                    </span>
                                                    <div className="ai-emp-meta">
                                                        <span>Shared collective task queue</span>
                                                    </div>
                                                </div>
                                            </div>
                                        </div>

                                        {filteredEmployees.map((emp) => {
                                            const ai = aiScores[emp.employeeId];
                                            const isBestPick = Boolean(aiEnabled && emp.employeeId === topRankedEmployeeId);
                                            return (
                                                <div key={emp.employeeId}>
                                                    <div
                                                        className={`ai-emp-row${selectedEmployeeId === emp.employeeId ? ' selected' : ''}`}
                                                        onClick={() => {
                                                            setSelectedEmployeeId(emp.employeeId);
                                                            setErrors(prev => ({ ...prev, destination: '' }));
                                                        }}
                                                    >
                                                        <div className="ai-emp-row-main">
                                                            <input type="radio" name="ai-emp"
                                                                checked={selectedEmployeeId === emp.employeeId}
                                                                onChange={() => { }} />
                                                            <div className="ai-emp-avatar-col">
                                                                <div className="ai-emp-avatar">{getInitials(emp.employeeName)}</div>
                                                                <span className={`ai-emp-status-badge ${emp.isAvailable ? 'active' : 'inactive'}`}>
                                                                    <span className={`ai-emp-dot ${emp.isAvailable ? 'active' : 'inactive'}`} />
                                                                    <span>{emp.availabilityStatus}</span>
                                                                </span>
                                                            </div>
                                                            <div className="ai-emp-info">
                                                                <span className="ai-emp-name">{emp.employeeName}</span>
                                                                <div className="ai-emp-meta">
                                                                    <span className="ai-emp-dept">{emp.department}</span>
                                                                    {emp.role && <span className="ai-emp-role">• {emp.role}</span>}
                                                                </div>
                                                            </div>
                                                            <div className="ai-emp-score-col">
                                                                <div className="ai-emp-workload">
                                                                    {ai && aiEnabled ? (
                                                                        <>
                                                                            <span className="ai-emp-count" style={{
                                                                                color: ai.score >= 0.5 ? '#059669' : ai.score >= 0 ? '#0284C7' : ai.score >= -1 ? '#D97706' : '#DC2626'
                                                                            }}>
                                                                                {ai.score.toFixed(4)}
                                                                            </span>
                                                                            <span className="ai-emp-count-label">score</span>
                                                                        </>
                                                                    ) : (
                                                                        <>
                                                                            <span className="ai-emp-count">{emp.activeTaskCount}</span>
                                                                            <span className="ai-emp-count-label">active</span>
                                                                        </>
                                                                    )}
                                                                </div>
                                                                {aiEnabled && (ai?.rank || isBestPick) && (
                                                                    <div className="ai-emp-badges">
                                                                        {ai?.rank && (
                                                                            <span className="ai-rank-badge">#{ai.rank}</span>
                                                                        )}
                                                                        {isBestPick && (
                                                                            <span className="ai-best-badge"><Zap size={10} /> Best</span>
                                                                        )}
                                                                    </div>
                                                                )}
                                                            </div>
                                                        </div>
                                                        {aiEnabled && ai?.rationale && (
                                                            <div className="ai-emp-rationale">
                                                                <span className="ai-emp-rationale-badge">AI Rationale</span>
                                                                <span className="ai-emp-rationale-text">{ai.rationale}</span>
                                                            </div>
                                                        )}
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                ) : (
                                    <div className="ai-empty-state" style={{ padding: 14 }}>
                                        <UserCircle2 size={20} />
                                        <p style={{ margin: 0, fontSize: 12 }}>No available employees found matching filter.</p>
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>

                    {/* Review & Validate CTA */}
                    <div className="ai-card">
                        {formError && (
                            <div className="ai-error-banner" style={{ margin: '0 0 12px', padding: '8px 12px', fontSize: 12.5, width: '100%', boxSizing: 'border-box' }}>
                                <AlertCircle size={14} />
                                <span>{formError}</span>
                            </div>
                        )}
                        <button
                            type="button"
                            className="btn btn-primary"
                            onClick={handleReview}
                            style={{
                                width: '100%',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                gap: 8,
                                padding: '10px 18px',
                                fontSize: 13.5,
                                fontWeight: 700,
                                background: 'var(--teal, #00A99D)',
                                borderColor: 'var(--teal, #00A99D)',
                                color: '#fff',
                                borderRadius: 8,
                                boxShadow: '0 4px 14px rgba(0, 169, 157, 0.3)',
                                cursor: 'pointer',
                                transition: 'all 0.2s ease'
                            }}
                        >
                            <CheckCircle2 size={15} /> Review &amp; Validate Assignment <ArrowRight size={14} />
                        </button>
                    </div>
                </div>
            </div>

            {/* ── Duplicate task warning (U-001) ── */}
            {renderDuplicateModal()}
        </div>
    );
};

export default AIAssignmentView;
