import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
    DollarSign,
    AlertCircle,
    CheckCircle2,
    Clock,
    FileText,
    RefreshCw,
    Search,
    Copy,
    Check,
    TrendingUp,
    Building,
    Eye,
    X,
    Calendar,
    Activity,
    Sparkles,
    ShieldAlert,
    CreditCard,
    ExternalLink,
    Zap,
    FileCheck,
    ChevronLeft,
    ChevronRight,
    ChevronDown,
    UserCheck,
    AlertTriangle,
    Users,
    Receipt,
} from 'lucide-react';
import { ResponsiveContainer, PieChart, Pie, Cell, Tooltip, BarChart, Bar, XAxis, YAxis, CartesianGrid, Legend } from 'recharts';
import api from '../../api';
import ClientManagementView from '../ClientManagement/ClientManagementView';
import LiquidationCorrectionsView from '../LiquidationCorrections/LiquidationCorrectionsView';
import StatusCard from '../StatusCard/StatusCard';
import {

    FomsDashboardFinancialSummary,
    FomsClientFinancialSummaryItem,
    FomsRecentInvoiceItem,
    FomsFinancialMetricsViewProps,
} from './types';
import FomsGraphRoutingPanel from './FomsGraphRoutingPanel';
import FomsEndorsementPanel from './FomsEndorsementPanel';
import FormModal from '../FormModal/FormModal';
import { getTabAuthItem } from '../Auth/authRedirect';
import '../ui/DataTable.css';
import './FomsFinancialMetricsView.css';

// Initial empty dataset before live FOMS synchronization
const EMPTY_FINANCIAL_SUMMARY: FomsDashboardFinancialSummary = {
    totalOutstandingBalance: 0,
    totalOverdueBalance: 0,
    totalInvoicesTracked: 0,
    overdueInvoicesCount: 0,
    paidInvoicesCount: 0,
    pendingInvoicesCount: 0,
    lastUpdatedAt: new Date().toISOString(),
    topOutstandingClients: [],
};

export const FomsFinancialMetricsView: React.FC<FomsFinancialMetricsViewProps> = ({
    embedded = false,
    summaryOnly = false,
    showHeader = true,
    pollingInterval = 30000,
    initialTab = 'balances',
    onViewClientTasks,
    onOpenTask,
    onCreateTaskForEndorsement,
    onNavigateToCreateTask,
    onTaskCreated,
    initialClientAccountId,
    onSummaryDataChange,
}) => {
    const [activeHubTab, setActiveHubTab] = useState<'balances' | 'routing' | 'endorsement' | 'clients' | 'liquidation'>(initialTab || 'balances');
    const [moreMenuOpen, setMoreMenuOpen] = useState(false);
    const [mobileHubMenuOpen, setMobileHubMenuOpen] = useState(false);
    const mobileHubRef = useRef<HTMLDivElement | null>(null);
    const [visibleHubTabCount, setVisibleHubTabCount] = useState(5);
    const hubNavRef = useRef<HTMLDivElement | null>(null);
    const moreDropdownRef = useRef<HTMLDivElement | null>(null);

    useEffect(() => {
        const el = hubNavRef.current;
        if (!el || typeof ResizeObserver === 'undefined') return;
        const updateCount = (width: number) => {
            if (width <= 0) return;
            if (width >= 980) setVisibleHubTabCount(5);
            else if (width >= 780) setVisibleHubTabCount(4);
            else if (width >= 580) setVisibleHubTabCount(3);
            else setVisibleHubTabCount(2);
        };
        updateCount(el.clientWidth);
        const observer = new ResizeObserver(entries => {
            for (const entry of entries) {
                updateCount(entry.contentRect.width);
            }
        });
        observer.observe(el);
        return () => observer.disconnect();
    }, []);

    useEffect(() => {
        if (!moreMenuOpen) return;
        const handleClickOutside = (e: MouseEvent) => {
            if (moreDropdownRef.current && !moreDropdownRef.current.contains(e.target as Node)) {
                setMoreMenuOpen(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, [moreMenuOpen]);

    useEffect(() => {
        if (!mobileHubMenuOpen) return;
        const handleClickOutside = (e: MouseEvent) => {
            if (mobileHubRef.current && !mobileHubRef.current.contains(e.target as Node)) {
                setMobileHubMenuOpen(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, [mobileHubMenuOpen]);

    const [tableTab, setTableTab] = useState<'clients' | 'recent_invoices' | 'payments'>('clients');
    const [payments, setPayments] = useState<any[]>([]);
    const [paymentsLoading, setPaymentsLoading] = useState(false);
    const [paymentsPage, setPaymentsPage] = useState(1);
    const [paymentsTotalCount, setPaymentsTotalCount] = useState(0);
    const [paymentsTotalPages, setPaymentsTotalPages] = useState(1);

    // Filter and Sort states
    const [searchQuery, setSearchQuery] = useState<string>('');
    const [statusFilter, setStatusFilter] = useState<'all' | 'overdue' | 'with_balance' | 'paid' | 'pending' | 'disputed' | 'due_soon'>('all');

    // Current logged in role for Scoped Metrics Presentation (FR-011 / FR-012)
    const currentUserRole = getTabAuthItem('userRole') || getTabAuthItem('role') || 'Manager';
    const currentUserId = getTabAuthItem('userId') || getTabAuthItem('employeeId') || undefined;
    const isCoordinator = currentUserRole.toLowerCase() === 'coordinator';

    useEffect(() => {
        if (isCoordinator) {
            if (tableTab === 'payments') setTableTab('clients');
            return;
        }
        let cancelled = false;
        const fetchPayments = async () => {
            if (tableTab === 'payments') setPaymentsLoading(true);
            try {
                const params: Record<string, string | number> = {
                    page: paymentsPage,
                    pageSize: 8,
                };
                if (statusFilter !== 'all' && ['paid', 'pending', 'overdue', 'unpaid'].includes(statusFilter)) {
                    params.status = statusFilter;
                }
                if (searchQuery.trim()) {
                    params.search = searchQuery.trim();
                }
                const res = await api.get<any>('/api/foms-integration/payments', params);
                const payload = res.data?.data ?? res.data;
                if (!cancelled && payload) {
                    const items = Array.isArray(payload.items) ? payload.items : Array.isArray(payload) ? payload : [];
                    setPayments(items);
                    // Backend returns { items, total, totalCount, totalPages, page, pageSize }
                    const total = payload.total ?? payload.totalCount ?? items.length;
                    setPaymentsTotalCount(total);
                    setPaymentsTotalPages(Math.max(1, payload.totalPages ?? Math.ceil(total / 8)));
                }
            } catch (err) {
                if (!cancelled) {
                    console.warn('[FOMS] Failed to fetch payments:', err);
                    setPayments([]);
                }
            } finally {
                if (!cancelled) setPaymentsLoading(false);
            }
        };
        fetchPayments();
        return () => { cancelled = true; };
    }, [isCoordinator, tableTab, paymentsPage, statusFilter, searchQuery]);
    const [liveData, setLiveData] = useState<FomsDashboardFinancialSummary | null>(null);
    const [loading, setLoading] = useState<boolean>(true);
    const [refreshing, setRefreshing] = useState<boolean>(false);
    const [error, setError] = useState<string | null>(null);
    const [lastSyncedTime, setLastSyncedTime] = useState<Date | null>(null);

    useEffect(() => {
        if (isCoordinator && activeHubTab === 'clients') {
            setActiveHubTab('balances');
        }
    }, [isCoordinator, activeHubTab]);

    // Sort state
    const [sortBy, setSortBy] = useState<'balance_desc' | 'balance_asc' | 'overdue_desc' | 'name_asc' | 'date_asc'>('balance_desc');

    // Pagination state
    const [currentPage, setCurrentPage] = useState<number>(1);
    const [recentInvoicesPage, setRecentInvoicesPage] = useState<number>(1);
    const pageSize = 8;

    // UI Interactive States
    const [selectedClient, setSelectedClient] = useState<FomsClientFinancialSummaryItem | null>(null);
    const [copiedId, setCopiedId] = useState<string | null>(null);

    // Fetch FOMS dashboard summary from the backend
    const fetchFomsSummary = useCallback(async (silent = false) => {
        if (!silent) setRefreshing(true);
        try {
            const res = await api.get('/api/integration/foms/dashboard-summary');
            const data: FomsDashboardFinancialSummary = res.data?.data || res.data;

            if (data) {
                setLiveData(data);
                setError(null);
                setLastSyncedTime(new Date());
            }
        } catch (err: any) {
            console.warn('[FOMS] Failed to fetch live financial summary from backend:', err?.message || err);
            setError(err?.response?.data?.message || 'Unable to synchronize with FOMS financial service.');
        } finally {
            setLoading(false);
            setRefreshing(false);
        }
    }, []);

    // Initial load and periodic silent polling (near-real-time update per FR-038)
    useEffect(() => {
        fetchFomsSummary(false);

        const interval = setInterval(() => {
            if (document.visibilityState === 'visible' && activeHubTab === 'balances') {
                fetchFomsSummary(true);
            }
        }, pollingInterval);

        return () => clearInterval(interval);
    }, [fetchFomsSummary, pollingInterval, activeHubTab]);

    // Active dataset strictly from live FOMS integration
    const activeSummary = useMemo(() => {
        return liveData || EMPTY_FINANCIAL_SUMMARY;
    }, [liveData]);

    useEffect(() => {
        onSummaryDataChange?.(activeSummary);
    }, [activeSummary, onSummaryDataChange]);

    // Copy Account ID Helper
    const handleCopyAccountId = (id: string, e: React.MouseEvent) => {
        e.stopPropagation();
        navigator.clipboard?.writeText(id);
        setCopiedId(id);
        setTimeout(() => setCopiedId(null), 2000);
    };

    // Currency Formatter
    const formatCurrency = (val: number | undefined | null) => {
        const num = val ?? 0;
        return `₱${num.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    };

    // Relative Time Helper
    const getRelativeSyncTime = () => {
        if (!lastSyncedTime) return 'Just now';
        const diffSec = Math.floor((Date.now() - lastSyncedTime.getTime()) / 1000);
        if (diffSec < 5) return 'Just now';
        if (diffSec < 60) return `${diffSec}s ago`;
        const diffMin = Math.floor(diffSec / 60);
        return `${diffMin}m ago`;
    };

    // Relative Due Date Helper
    const formatDueDateRelative = (dateStr: string | null) => {
        if (!dateStr) return { text: 'Settled', isOverdue: false, isUpcoming: false };
        const due = new Date(dateStr);
        const now = new Date();
        const diffDays = Math.ceil((due.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));

        if (diffDays < 0) {
            return {
                text: `${Math.abs(diffDays)} day${Math.abs(diffDays) !== 1 ? 's' : ''} overdue`,
                isOverdue: true,
                isUpcoming: false,
            };
        }
        if (diffDays === 0) {
            return { text: 'Due today', isOverdue: true, isUpcoming: false };
        }
        return {
            text: `Due in ${diffDays} day${diffDays !== 1 ? 's' : ''}`,
            isOverdue: false,
            isUpcoming: true,
        };
    };

    // Filter & Sort clients list
    const filteredClients = useMemo(() => {
        const clients = activeSummary.topOutstandingClients || [];
        const query = searchQuery.trim().toLowerCase();

        return clients
            .filter(client => {
                if (!client) return false;
                // Search match
                if (query) {
                    const matchName = (client.clientName || '').toLowerCase().includes(query);
                    const matchId = (client.clientAccountId || '').toLowerCase().includes(query);
                    if (!matchName && !matchId) return false;
                }

                const clientStatus = (client.latestStatus || '').toLowerCase();

                // Status chip filter
                if (statusFilter === 'overdue') {
                    return (client.overdueInvoicesCount || 0) > 0 || clientStatus === 'overdue';
                }
                if (statusFilter === 'with_balance') {
                    return (client.outstandingBalance || 0) > 0;
                }
                if (statusFilter === 'paid') {
                    return clientStatus === 'paid' || (client.outstandingBalance || 0) === 0;
                }
                if (statusFilter === 'pending') {
                    return clientStatus === 'sent' || clientStatus === 'approved' || clientStatus === 'draft' || clientStatus === 'pending';
                }
                if (statusFilter === 'disputed') {
                    return clientStatus.includes('disput');
                }
                if (statusFilter === 'due_soon') {
                    if (clientStatus.includes('due soon') || clientStatus.includes('duesoon')) return true;
                    if (!client.nextDueDate) return false;
                    const diffDays = Math.ceil((new Date(client.nextDueDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24));
                    return diffDays >= 0 && diffDays <= 7;
                }
                return true;
            })
            .sort((a, b) => {
                if (!a || !b) return 0;
                if (sortBy === 'balance_desc') return (b.outstandingBalance || 0) - (a.outstandingBalance || 0);
                if (sortBy === 'balance_asc') return (a.outstandingBalance || 0) - (b.outstandingBalance || 0);
                if (sortBy === 'overdue_desc') return (b.overdueInvoicesCount || 0) - (a.overdueInvoicesCount || 0);
                if (sortBy === 'name_asc') return (a.clientName || '').localeCompare(b.clientName || '');
                if (sortBy === 'date_asc') {
                    if (!a.nextDueDate) return 1;
                    if (!b.nextDueDate) return -1;
                    return new Date(a.nextDueDate).getTime() - new Date(b.nextDueDate).getTime();
                }
                return 0;
            });
    }, [activeSummary, searchQuery, statusFilter, sortBy]);

    // Computed counts for Disputed and Due Soon
    const disputedCount = useMemo(() => {
        if (typeof activeSummary.disputedInvoicesCount === 'number') return activeSummary.disputedInvoicesCount;
        return (activeSummary.topOutstandingClients || []).filter(c => (c.latestStatus || '').toLowerCase().includes('disput')).length;
    }, [activeSummary]);

    const dueSoonCount = useMemo(() => {
        if (typeof activeSummary.dueSoonInvoicesCount === 'number') return activeSummary.dueSoonInvoicesCount;
        return (activeSummary.topOutstandingClients || []).filter(c => {
            const s = (c.latestStatus || '').toLowerCase();
            if (s.includes('due soon') || s.includes('duesoon')) return true;
            if (!c.nextDueDate) return false;
            const diffDays = Math.ceil((new Date(c.nextDueDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24));
            return diffDays >= 0 && diffDays <= 7;
        }).length;
    }, [activeSummary]);

    // Filtered Recent Invoices Stream (if available from API payload)
    const filteredRecentInvoices = useMemo(() => {
        const list = activeSummary.recentInvoices || [];
        const query = searchQuery.trim().toLowerCase();
        return list.filter(inv => {
            if (!inv) return false;
            if (query) {
                const matchName = (inv.clientName || '').toLowerCase().includes(query);
                const matchInv = (inv.invoiceNumber || '').toLowerCase().includes(query);
                const matchAcc = (inv.clientAccountId || '').toLowerCase().includes(query);
                if (!matchName && !matchInv && !matchAcc) return false;
            }
            const invStatus = (inv.invoiceStatus || '').toLowerCase();
            const payStatus = (inv.paymentStatus || '').toLowerCase();
            const dueStatus = (inv.dueStatus || '').toLowerCase();

            if (statusFilter === 'overdue') {
                return dueStatus === 'overdue' || invStatus === 'overdue';
            }
            if (statusFilter === 'with_balance') {
                return (inv.outstandingBalance || 0) > 0;
            }
            if (statusFilter === 'paid') {
                return payStatus === 'paid' || (inv.outstandingBalance || 0) <= 0;
            }
            if (statusFilter === 'pending') {
                return payStatus !== 'paid' && dueStatus !== 'overdue';
            }
            if (statusFilter === 'disputed') {
                return invStatus.includes('disput');
            }
            if (statusFilter === 'due_soon') {
                return dueStatus === 'due soon' || dueStatus === 'duesoon';
            }
            return true;
        });
    }, [activeSummary.recentInvoices, searchQuery, statusFilter]);

    // Pagination calculations
    const totalPages = Math.max(1, Math.ceil(filteredClients.length / pageSize));
    const paginatedClients = useMemo(() => {
        const startIndex = (currentPage - 1) * pageSize;
        return filteredClients.slice(startIndex, startIndex + pageSize);
    }, [filteredClients, currentPage, pageSize]);

    const recentInvoicesTotalPages = Math.max(1, Math.ceil(filteredRecentInvoices.length / pageSize));
    const paginatedRecentInvoices = useMemo(() => {
        const startIndex = (recentInvoicesPage - 1) * pageSize;
        return filteredRecentInvoices.slice(startIndex, startIndex + pageSize);
    }, [filteredRecentInvoices, recentInvoicesPage, pageSize]);

    useEffect(() => {
        if (currentPage > totalPages) {
            setCurrentPage(1);
        }
    }, [totalPages, currentPage]);

    useEffect(() => {
        if (recentInvoicesPage > recentInvoicesTotalPages) {
            setRecentInvoicesPage(1);
        }
    }, [recentInvoicesTotalPages, recentInvoicesPage]);

    // Donut Chart Data for Invoice Statuses
    const chartData = useMemo(() => {
        const paid = activeSummary.paidInvoicesCount || 0;
        const overdue = activeSummary.overdueInvoicesCount || 0;
        const pending = activeSummary.pendingInvoicesCount || 0;

        return [
            { name: 'Paid / Settled', value: paid, color: '#059669' },
            { name: 'Pending / In-Term', value: pending, color: '#D97706' },
            { name: 'Overdue Invoices', value: overdue, color: '#DC2626' },
        ].filter(d => d.value > 0);
    }, [activeSummary]);

    // Proportional exposure calculations
    const totalTracked = activeSummary.totalInvoicesTracked || 1;
    const paidPct = Math.round(((activeSummary.paidInvoicesCount || 0) / totalTracked) * 100);
    const overduePct = Math.round(((activeSummary.overdueInvoicesCount || 0) / totalTracked) * 100);
    const pendingPct = Math.max(0, 100 - paidPct - overduePct);

    // Collection rate percentage
    const collectionRate = totalTracked > 0 ? Math.round(((activeSummary.paidInvoicesCount || 0) / totalTracked) * 100) : 0;

    if (summaryOnly) {
        const topClientsChartData = (activeSummary.topOutstandingClients || [])
            .slice(0, 5)
            .map(c => {
                const totalK = Math.round((c.outstandingBalance || 0) / 1000);
                const overdueK = Math.round((c.overdueBalance || 0) / 1000);
                return {
                    name: c.clientName.length > 18 ? `${c.clientName.slice(0, 16)}…` : c.clientName,
                    balance: totalK,
                    overdue: overdueK,
                    inTerm: Math.max(0, totalK - overdueK),
                };
            });

        const agingTotals = (activeSummary.topOutstandingClients || []).reduce<Record<string, number>>((acc, c) => {
            const bracket = c.agingBracket || 'Current';
            acc[bracket] = (acc[bracket] || 0) + Math.round((c.outstandingBalance || 0) / 1000);
            return acc;
        }, {});
        const agingChartData = Object.entries(agingTotals).map(([bracket, amountK]) => ({ bracket, amountK }));
        const AGING_COLORS = ['#00A99D', '#0284C7', '#D97706', '#DC2626', '#4F46E5'];

        return (
            <div className="foms-container foms-embedded" style={{ gap: 16 }}>
                <div className="stats-row" style={{ padding: 0 }}>
                    <StatusCard
                        icon={<DollarSign size={20} strokeWidth={2.3} />}
                        variant="teal"
                        label="TOTAL OUTSTANDING"
                        value={formatCurrency(activeSummary.totalOutstandingBalance)}
                        subtext="Active billing across all clients"
                    />
                    <StatusCard
                        icon={<AlertCircle size={20} strokeWidth={2.3} />}
                        variant="danger"
                        label="OVERDUE EXPOSURE"
                        value={formatCurrency(activeSummary.totalOverdueBalance)}
                        subtext="Requires collection follow-up"
                    />
                    <StatusCard
                        icon={<FileText size={20} strokeWidth={2.3} />}
                        variant="info"
                        label="TRACKED INVOICES"
                        value={activeSummary.totalInvoicesTracked}
                        subtext="Synchronized from FOMS"
                    />
                    <StatusCard
                        icon={<CheckCircle2 size={20} strokeWidth={2.3} />}
                        variant="success"
                        label="SETTLED / PAID"
                        value={activeSummary.paidInvoicesCount}
                        subtext={`${collectionRate}% settlement rate`}
                    />
                </div>

                <div className="dashboard-bottom-row" style={{ marginTop: 0 }}>
                    {/* Chart 1: Invoice Status Breakdown */}
                    <div className="card" style={{ display: 'flex', flexDirection: 'column' }}>
                        <div className="card-header-layout">
                            <div className="card-header-title">
                                <FileText size={16} color="var(--teal, #00A99D)" />
                                <h3>Invoice Status Breakdown</h3>
                            </div>
                            {onViewClientTasks && (
                                <button type="button" className="view-all-link" onClick={() => onViewClientTasks('', '')}>
                                    View All →
                                </button>
                            )}
                        </div>
                        <div className="foms-donut-layout">
                            <div className="foms-donut-ring">
                                <ResponsiveContainer width="100%" height="100%">
                                    <PieChart>
                                        <Pie
                                            data={chartData}
                                            cx="50%"
                                            cy="50%"
                                            innerRadius={48}
                                            outerRadius={72}
                                            paddingAngle={3}
                                            dataKey="value"
                                            stroke="none"
                                        >
                                            {chartData.map((entry, index) => (
                                                <Cell key={`summary-cell-${index}`} fill={entry.color} />
                                            ))}
                                        </Pie>
                                        <Tooltip
                                            contentStyle={{
                                                borderRadius: 10,
                                                border: '1px solid var(--border)',
                                                fontSize: 12,
                                                boxShadow: 'var(--sh2)',
                                            }}
                                        />
                                    </PieChart>
                                </ResponsiveContainer>
                                <div
                                    style={{
                                        position: 'absolute',
                                        inset: 0,
                                        display: 'flex',
                                        flexDirection: 'column',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        pointerEvents: 'none',
                                    }}
                                >
                                    <span style={{ fontSize: '1.2rem', fontWeight: 800, color: 'var(--tp, #0F172A)' }}>
                                        {activeSummary.totalInvoicesTracked}
                                    </span>
                                    <span style={{ fontSize: '0.65rem', color: 'var(--tt, #6B7280)', fontWeight: 600 }}>
                                        INVOICES
                                    </span>
                                </div>
                            </div>
                            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 10 }}>
                                {chartData.map(item => {
                                    const pct = Math.round((item.value / totalTracked) * 100);
                                    return (
                                        <div key={item.name} style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                                                <span style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--ts, #374151)' }}>
                                                    <span style={{ width: 8, height: 8, borderRadius: '50%', background: item.color }} />
                                                    {item.name}
                                                </span>
                                                <span style={{ fontWeight: 700, color: 'var(--tp, #0F172A)' }}>
                                                    {item.value} ({pct}%)
                                                </span>
                                            </div>
                                            <div style={{ height: 5, background: '#f1f5f9', borderRadius: 3, overflow: 'hidden' }}>
                                                <div style={{ width: `${pct}%`, height: '100%', background: item.color, borderRadius: 3 }} />
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    </div>

                    {/* Chart 2: Top Outstanding Clients */}
                    <div className="card" style={{ display: 'flex', flexDirection: 'column' }}>
                        <div className="card-header-layout">
                            <div className="card-header-title">
                                <Building size={16} color="var(--info, #0284C7)" />
                                <h3>Top Outstanding Clients (₱k)</h3>
                            </div>
                            {onViewClientTasks && (
                                <button type="button" className="view-all-link" onClick={() => onViewClientTasks('', '')}>
                                    View All →
                                </button>
                            )}
                        </div>
                        <div className="foms-chart-wrap">
                            <ResponsiveContainer width="100%" height={230}>
                                <BarChart data={topClientsChartData} layout="vertical" margin={{ top: 8, right: 12, left: 0, bottom: 4 }}>
                                    <CartesianGrid strokeDasharray="3 3" stroke="var(--border, #E2E8F0)" horizontal={false} />
                                    <XAxis type="number" tick={{ fontSize: 10, fill: 'var(--tt, #6B7280)' }} axisLine={false} tickLine={false} />
                                    <YAxis dataKey="name" type="category" width={95} tick={{ fontSize: 10, fill: 'var(--ts, #374151)' }} axisLine={false} tickLine={false} />
                                    <Tooltip
                                        contentStyle={{ borderRadius: 10, border: '1px solid var(--border)', fontSize: 12, boxShadow: 'var(--sh2)' }}
                                        formatter={(v: unknown) => [`₱${Number(v ?? 0).toLocaleString()}k`, 'Outstanding']}
                                    />
                                    <Bar dataKey="balance" radius={[0, 6, 6, 0]} maxBarSize={22}>
                                        {topClientsChartData.map((_, i) => (
                                            <Cell key={i} fill={AGING_COLORS[i % AGING_COLORS.length]} />
                                        ))}
                                    </Bar>
                                </BarChart>
                            </ResponsiveContainer>
                        </div>
                    </div>

                    {/* Chart 3: Exposure by Aging Bracket */}
                    <div className="card" style={{ display: 'flex', flexDirection: 'column' }}>
                        <div className="card-header-layout">
                            <div className="card-header-title">
                                <TrendingUp size={16} color="var(--teal, #00A99D)" />
                                <h3>Exposure by Aging Bracket (₱k)</h3>
                            </div>
                            {onViewClientTasks && (
                                <button type="button" className="view-all-link" onClick={() => onViewClientTasks('', '')}>
                                    View All →
                                </button>
                            )}
                        </div>
                        <div className="foms-chart-wrap">
                            <ResponsiveContainer width="100%" height={230}>
                                <BarChart data={agingChartData} margin={{ top: 14, right: 10, left: -16, bottom: 4 }}>
                                    <CartesianGrid strokeDasharray="3 3" stroke="var(--border, #E2E8F0)" vertical={false} />
                                    <XAxis dataKey="bracket" tick={{ fontSize: 10, fill: 'var(--ts, #374151)' }} axisLine={false} tickLine={false} />
                                    <YAxis tick={{ fontSize: 10, fill: 'var(--tt, #6B7280)' }} axisLine={false} tickLine={false} />
                                    <Tooltip
                                        contentStyle={{ borderRadius: 10, border: '1px solid var(--border)', fontSize: 12, boxShadow: 'var(--sh2)' }}
                                        formatter={(v: unknown) => [`₱${Number(v ?? 0).toLocaleString()}k`, 'Balance']}
                                    />
                                    <Bar dataKey="amountK" radius={[6, 6, 0, 0]} maxBarSize={40}>
                                        {agingChartData.map((_, i) => (
                                            <Cell key={i} fill={AGING_COLORS[i % AGING_COLORS.length]} />
                                        ))}
                                    </Bar>
                                </BarChart>
                            </ResponsiveContainer>
                        </div>
                    </div>
                </div>

                {/* Row 2: Receivables Risk & Settlement Health + Client In-Term vs Overdue Exposure */}
                <div className="dashboard-grid foms-risk-grid">
                    {/* Card 4: Receivables Risk & Settlement Health */}
                    <div className="card" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                        <div>
                            <div className="card-header-layout">
                                <div className="card-header-title">
                                    <ShieldAlert size={16} color="var(--warn, #D97706)" />
                                    <h3>Receivables Risk &amp; Settlement Health</h3>
                                </div>
                                {onViewClientTasks && (
                                    <button type="button" className="view-all-link" onClick={() => onViewClientTasks('', '')}>
                                        View All →
                                    </button>
                                )}
                            </div>
                            <p style={{ margin: '0 0 14px', fontSize: 12, color: 'var(--tt, #6B7280)' }}>
                                Proportional invoice settlement health, overdue exposure, and dispute risk indicators.
                            </p>

                            <div className="foms-exposure-bar-wrap" style={{ marginBottom: 12 }}>
                                <div
                                    className="foms-exposure-bar-segment foms-exposure-bar-paid"
                                    style={{ width: `${paidPct}%` }}
                                    title={`Settled / Paid: ${paidPct}%`}
                                />
                                <div
                                    className="foms-exposure-bar-segment foms-exposure-bar-pending"
                                    style={{ width: `${pendingPct}%` }}
                                    title={`In-Term / Pending: ${pendingPct}%`}
                                />
                                <div
                                    className="foms-exposure-bar-segment foms-exposure-bar-overdue"
                                    style={{ width: `${overduePct}%` }}
                                    title={`Overdue: ${overduePct}%`}
                                />
                            </div>

                            <div className="foms-exposure-legend" style={{ marginBottom: 16 }}>
                                <div className="foms-exposure-legend-item">
                                    <span className="foms-legend-dot" style={{ background: '#059669' }} />
                                    <span>Paid ({paidPct}%)</span>
                                </div>
                                <div className="foms-exposure-legend-item">
                                    <span className="foms-legend-dot" style={{ background: '#D97706' }} />
                                    <span>In-Term ({pendingPct}%)</span>
                                </div>
                                <div className="foms-exposure-legend-item">
                                    <span className="foms-legend-dot" style={{ background: '#DC2626' }} />
                                    <span>Overdue ({overduePct}%)</span>
                                </div>
                            </div>
                        </div>

                        <div className="foms-exposure-stat-box" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(105px, 1fr))' }}>
                            <div className="foms-stat-metric">
                                <span className="foms-stat-label">Collection Rate</span>
                                <span className="foms-stat-val" style={{ color: '#059669' }}>
                                    {collectionRate}%
                                </span>
                            </div>
                            <div className="foms-stat-metric">
                                <span className="foms-stat-label">Overdue Ratio</span>
                                <span className="foms-stat-val" style={{ color: overduePct > 15 ? '#DC2626' : '#D97706' }}>
                                    {overduePct}%
                                </span>
                            </div>
                            <div className="foms-stat-metric">
                                <span className="foms-stat-label">Delinquent Clients</span>
                                <span className="foms-stat-val" style={{ color: '#DC2626' }}>
                                    {(activeSummary.topOutstandingClients || []).filter(c => (c.overdueInvoicesCount || 0) > 0).length}
                                </span>
                            </div>
                            <div className="foms-stat-metric">
                                <span className="foms-stat-label">Disputed</span>
                                <span className="foms-stat-val" style={{ color: '#7c3aed' }}>
                                    {disputedCount}
                                </span>
                            </div>
                            <div className="foms-stat-metric">
                                <span className="foms-stat-label">Due Soon</span>
                                <span className="foms-stat-val" style={{ color: '#D97706' }}>
                                    {dueSoonCount}
                                </span>
                            </div>
                        </div>
                    </div>

                    {/* Card 5: Client In-Term vs Overdue Exposure */}
                    <div className="card" style={{ display: 'flex', flexDirection: 'column' }}>
                        <div className="card-header-layout">
                            <div className="card-header-title">
                                <Activity size={16} color="var(--teal, #00A99D)" />
                                <h3>Client In-Term vs. Overdue Exposure (₱k)</h3>
                            </div>
                            {onViewClientTasks && (
                                <button type="button" className="view-all-link" onClick={() => onViewClientTasks('', '')}>
                                    View All →
                                </button>
                            )}
                        </div>
                        <div className="foms-chart-wrap">
                            <ResponsiveContainer width="100%" height={240}>
                                <BarChart data={topClientsChartData} margin={{ top: 12, right: 10, left: -14, bottom: 16 }}>
                                    <CartesianGrid strokeDasharray="3 3" stroke="var(--border, #E2E8F0)" vertical={false} />
                                    <XAxis dataKey="name" tick={{ fontSize: 10, fill: 'var(--ts, #374151)' }} axisLine={false} tickLine={false} interval="preserveStartEnd" />
                                    <YAxis tick={{ fontSize: 10, fill: 'var(--tt, #6B7280)' }} axisLine={false} tickLine={false} />
                                    <Tooltip
                                        contentStyle={{ borderRadius: 10, border: '1px solid var(--border)', fontSize: 12, boxShadow: 'var(--sh2)' }}
                                        formatter={(v: unknown, name: unknown) => [`₱${Number(v ?? 0).toLocaleString()}k`, String(name)]}
                                    />
                                    <Legend
                                        verticalAlign="top"
                                        align="right"
                                        iconType="circle"
                                        iconSize={8}
                                        wrapperStyle={{ fontSize: 11, paddingBottom: 8 }}
                                    />
                                    <Bar dataKey="inTerm" name="In-Term" stackId="exposure" fill="#00A99D" radius={[0, 0, 0, 0]} maxBarSize={38} />
                                    <Bar dataKey="overdue" name="Overdue" stackId="exposure" fill="#DC2626" radius={[6, 6, 0, 0]} maxBarSize={38} />
                                </BarChart>
                            </ResponsiveContainer>
                        </div>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className={`foms-container ${embedded ? 'foms-embedded' : ''}`}>
            {/* ── Live Integration Error Notice (if sync fails) ── */}
            {error && (
                <div
                    className="foms-demo-banner"
                    style={{
                        background: '#fef2f2',
                        borderColor: '#fecaca',
                        color: '#991b1b',
                    }}
                >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                        <AlertCircle size={16} color="#dc2626" />
                        <span style={{ fontWeight: 600 }}>Sync Notice:</span>
                        <span>{error}</span>
                    </div>
                    <button
                        type="button"
                        className="foms-btn-action"
                        onClick={() => fetchFomsSummary(false)}
                        style={{ background: '#ffffff', borderColor: '#fca5a5', color: '#991b1b' }}
                    >
                        Retry Sync
                    </button>
                </div>
            )}

            {/* ── Live Stream Header Bar ── */}
            {showHeader && (
                <div className="foms-header-bar">
                    <div className="foms-header-title-group">
                        <div className="foms-title-row">
                            <h2 className="foms-title">FOMS Financial &amp; Invoice Operations</h2>
                            <div className="foms-live-beacon">
                                <span className="foms-beacon-dot" />
                                <span>Live FOMS Feed</span>
                            </div>
                            {isCoordinator ? (
                                <span
                                    className="foms-badge-scope foms-badge-scope-coordinator"
                                    data-testid="foms-role-scope-badge"
                                    title="Role Scoping (FR-011): Dashboard figures are automatically filtered to your assigned client accounts only"
                                >
                                    <UserCheck size={12} /> Assigned Clients Scope (Coordinator)
                                </span>
                            ) : (
                                <span
                                    className="foms-badge-scope foms-badge-scope-manager"
                                    data-testid="foms-role-scope-badge"
                                    title="Role Scoping (FR-012): Company-wide aggregate figures across all clients and invoices"
                                >
                                    <Building size={12} /> Company-Wide Financial Scope (Manager)
                                </span>
                            )}
                        </div>
                        <p className="foms-subtitle">
                            {isCoordinator
                                ? 'Real-time financial status, aging brackets, and payment settlement visibility scoped to your assigned clients (FR-011)'
                                : 'Real-time client balance tracking & invoice settlement visibility from Finance Operations Management System'}
                        </p>
                    </div>

                    <div className="foms-header-actions">
                        <span className="foms-sync-time">Synced {getRelativeSyncTime()}</span>
                        <button
                            type="button"
                            className="foms-btn-sync"
                            onClick={() => fetchFomsSummary(false)}
                            disabled={refreshing}
                            title="Manually query FOMS for the latest payment statuses"
                        >
                            <RefreshCw size={13} className={refreshing ? 'foms-spin' : ''} />
                            <span>{refreshing ? 'Syncing...' : 'Sync Now'}</span>
                        </button>
                    </div>
                </div>
            )}

            {/* ── Sub-Navigation Tab Bar: Balances vs Collection Graph Routing vs Invoice Endorsement ── */}
            {(() => {
                const hubTabs: Array<{
                    key: 'balances' | 'routing' | 'endorsement' | 'clients' | 'liquidation';
                    label: string;
                    icon: React.ReactNode;
                    testId?: string;
                }> = [
                        { key: 'balances', label: 'Client Financial Balances', icon: <Building size={13} /> },
                        { key: 'routing', label: 'Collection Alerts', icon: <Zap size={13} className="foms-pulse-icon" /> },
                        { key: 'endorsement', label: 'Invoice Endorsement', icon: <FileCheck size={13} /> },
                        ...(!isCoordinator ? [{ key: 'clients' as const, label: 'Client Accounts', icon: <Users size={13} />, testId: 'hub-tab-clients' }] : []),
                        { key: 'liquidation', label: 'Liquidation Corrections', icon: <Receipt size={13} />, testId: 'hub-tab-liquidation' },
                    ];
                const primaryTabs = hubTabs.slice(0, visibleHubTabCount);
                const overflowTabs = hubTabs.slice(visibleHubTabCount);
                const activeOverflowTab = overflowTabs.find(t => t.key === activeHubTab);

                const activeHubItem = hubTabs.find(t => t.key === activeHubTab) || hubTabs[0];

                return (
                    <div className="foms-hub-nav-wrapper">
                        <div className="foms-hub-nav" ref={hubNavRef}>
                            {primaryTabs.map(tab => (
                                <button
                                    key={tab.key}
                                    type="button"
                                    className={`foms-hub-tab ${activeHubTab === tab.key ? 'active' : ''}`}
                                    onClick={() => { setActiveHubTab(tab.key); setMoreMenuOpen(false); }}
                                    data-testid={tab.testId}
                                >
                                    {tab.icon}
                                    <span>{tab.label}</span>
                                </button>
                            ))}

                            {overflowTabs.length > 0 && (
                                <div className="foms-hub-more-wrap" ref={moreDropdownRef}>
                                    <button
                                        type="button"
                                        className={`foms-hub-tab foms-hub-more-btn ${activeOverflowTab ? 'active' : ''}`}
                                        onClick={() => setMoreMenuOpen(prev => !prev)}
                                        aria-expanded={moreMenuOpen}
                                        aria-haspopup="menu"
                                    >
                                        <span>{activeOverflowTab ? activeOverflowTab.label : `More (${overflowTabs.length})`}</span>
                                        <ChevronDown size={13} style={{ transform: moreMenuOpen ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s ease' }} />
                                    </button>
                                    {moreMenuOpen && (
                                        <div className="foms-hub-more-menu" role="menu">
                                            {overflowTabs.map(tab => (
                                                <button
                                                    key={tab.key}
                                                    type="button"
                                                    role="menuitem"
                                                    className={`foms-hub-more-item ${activeHubTab === tab.key ? 'active' : ''}`}
                                                    onClick={() => { setActiveHubTab(tab.key); setMoreMenuOpen(false); }}
                                                    data-testid={tab.testId}
                                                >
                                                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                                                        {tab.icon}
                                                        <span>{tab.label}</span>
                                                    </span>
                                                </button>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>

                        {/* Mobile dropdown for FOMS subtabs (visible at <= 768px) */}
                        <div className="foms-hub-mobile rm2-subtab-mobile" ref={mobileHubRef}>
                            <button
                                type="button"
                                className={`rm2-subtab-mobile-trigger${mobileHubMenuOpen ? ' open' : ''}`}
                                onClick={() => setMobileHubMenuOpen(prev => !prev)}
                                aria-haspopup="listbox"
                                aria-expanded={mobileHubMenuOpen}
                            >
                                <span className="rm2-subtab-mobile-active">
                                    {activeHubItem.icon}
                                    <span className="rm2-subtab-mobile-label">{activeHubItem.label}</span>
                                </span>
                                <ChevronDown size={16} className={`rm2-subtab-mobile-chevron${mobileHubMenuOpen ? ' rotated' : ''}`} />
                            </button>
                            {mobileHubMenuOpen && (
                                <div className="rm2-subtab-mobile-menu" role="listbox">
                                    {hubTabs.map(tab => {
                                        const isActive = tab.key === activeHubTab;
                                        return (
                                            <button
                                                key={tab.key}
                                                type="button"
                                                role="option"
                                                aria-selected={isActive}
                                                className={`rm2-subtab-mobile-item${isActive ? ' active' : ''}`}
                                                onClick={() => { setActiveHubTab(tab.key); setMobileHubMenuOpen(false); }}
                                            >
                                                <span className="rm2-subtab-mobile-item-left">
                                                    {tab.icon}
                                                    <span>{tab.label}</span>
                                                </span>
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    </div>
                );
            })()}

            {activeHubTab === 'liquidation' ? (
                <LiquidationCorrectionsView
                    showHeader={false}
                    userRole={currentUserRole}
                    currentUserId={currentUserId}
                    onOpenTask={onOpenTask}
                    onTaskCreated={onTaskCreated}
                    onNavigateToCreateTask={onNavigateToCreateTask}
                />
            ) : activeHubTab === 'clients' && !isCoordinator ? (
                <ClientManagementView
                    showHeader={false}
                    initialClientAccountId={initialClientAccountId}
                    userRole={currentUserRole}
                    currentUserId={currentUserId}
                    onOpenTask={onOpenTask}
                    onNavigateToCreateTask={onNavigateToCreateTask}
                    fallbackClients={(activeSummary.topOutstandingClients || []).map((c: any) => ({
                        id: c.clientAccountId,
                        clientAccountId: c.clientAccountId,
                        clientName: c.clientName,
                        status: 'Active',
                        lastSyncedAt: activeSummary.lastSyncedAt || new Date().toISOString(),
                    }))}
                />
            ) : activeHubTab === 'endorsement' ? (

                <FomsEndorsementPanel
                    onOpenTask={onOpenTask}
                    onViewClientTasks={onViewClientTasks}
                    onCreateTaskForEndorsement={onCreateTaskForEndorsement}
                    onNavigateToCreateTask={onNavigateToCreateTask}
                    initialSubTab="pending"
                />
            ) : activeHubTab === 'routing' ? (
                <FomsGraphRoutingPanel
                    onOpenTask={onOpenTask}
                    onViewClientTasks={onViewClientTasks}
                    onNavigateToCreateTask={onNavigateToCreateTask}
                />
            ) : (
                <>
                    {/* ── Status KPI Cards Grid ── */}
                    <div className="stats-row" style={{ padding: 0, marginBottom: 20 }}>
                        <StatusCard
                            icon={<DollarSign size={20} strokeWidth={2.3} />}
                            variant="teal"
                            label="TOTAL OUTSTANDING"
                            value={formatCurrency(activeSummary.totalOutstandingBalance)}
                            subtext="Active billing across all clients"
                        />
                        <StatusCard
                            icon={<AlertCircle size={20} strokeWidth={2.3} />}
                            variant="danger"
                            label="OVERDUE EXPOSURE"
                            value={formatCurrency(activeSummary.totalOverdueBalance)}
                            subtext="Requires collection follow-up"
                        />
                        <StatusCard
                            icon={<FileText size={20} strokeWidth={2.3} />}
                            variant="info"
                            label="TRACKED INVOICES"
                            value={activeSummary.totalInvoicesTracked}
                            subtext="Synchronized from FOMS"
                        />
                        <StatusCard
                            icon={<Clock size={20} strokeWidth={2.3} />}
                            variant="danger"
                            label="OVERDUE INVOICES"
                            value={activeSummary.overdueInvoicesCount}
                            subtext="Past payment terms"
                        />
                        <StatusCard
                            icon={<CheckCircle2 size={20} strokeWidth={2.3} />}
                            variant="success"
                            label="SETTLED / PAID"
                            value={activeSummary.paidInvoicesCount}
                            subtext={`${collectionRate}% settlement rate`}
                        />
                        <StatusCard
                            icon={<CreditCard size={20} strokeWidth={2.3} />}
                            variant="warning"
                            label="IN-TERM / PENDING"
                            value={activeSummary.pendingInvoicesCount}
                            subtext="Awaiting client payment"
                        />
                        <StatusCard
                            icon={<AlertTriangle size={20} strokeWidth={2.3} />}
                            variant="new"
                            label="DISPUTED INVOICES"
                            value={disputedCount}
                            subtext="Inquiry / dispute pending"
                            testId="kpi-disputed-invoices"
                        />
                        <StatusCard
                            icon={<Calendar size={20} strokeWidth={2.3} />}
                            variant="warning"
                            label="DUE SOON INVOICES"
                            value={dueSoonCount}
                            subtext="Within 7-day payment window"
                            testId="kpi-due-soon-invoices"
                        />
                    </div>

                    {/* ── Analytics & Exposure Distribution Row ── */}
                    <div className="foms-analytics-grid">
                        {/* Visual Donut Chart: Invoice Settlement Statuses */}
                        <div className="foms-panel-card">
                            <div className="foms-panel-header">
                                <h3 className="foms-panel-title">
                                    <FileText size={16} style={{ color: 'var(--teal, #00A99D)' }} />
                                    <span>Invoice Status Breakdown</span>
                                </h3>
                                <span className="foms-panel-subtitle">{activeSummary.totalInvoicesTracked} total invoices</span>
                            </div>

                            <div className="foms-donut-layout">
                                <div className="foms-donut-ring">
                                    <ResponsiveContainer width="100%" height="100%">
                                        <PieChart>
                                            <Pie
                                                data={chartData}
                                                cx="50%"
                                                cy="50%"
                                                innerRadius={50}
                                                outerRadius={75}
                                                paddingAngle={3}
                                                dataKey="value"
                                                stroke="none"
                                            >
                                                {chartData.map((entry, index) => (
                                                    <Cell key={`cell-${index}`} fill={entry.color} />
                                                ))}
                                            </Pie>
                                            <Tooltip
                                                contentStyle={{
                                                    borderRadius: 8,
                                                    border: '1px solid #E2E8F0',
                                                    boxShadow: '0 4px 16px rgba(0,0,0,0.1)',
                                                    fontSize: 12,
                                                }}
                                            />
                                        </PieChart>
                                    </ResponsiveContainer>
                                    <div
                                        style={{
                                            position: 'absolute',
                                            inset: 0,
                                            display: 'flex',
                                            flexDirection: 'column',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            pointerEvents: 'none',
                                        }}
                                    >
                                        <span style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--tp, #0F172A)' }}>
                                            {activeSummary.totalInvoicesTracked}
                                        </span>
                                        <span style={{ fontSize: '0.68rem', color: 'var(--tt, #6B7280)', fontWeight: 600 }}>
                                            INVOICES
                                        </span>
                                    </div>
                                </div>

                                <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
                                    {chartData.map(item => {
                                        const pct = Math.round((item.value / totalTracked) * 100);
                                        return (
                                            <div key={item.name} style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem' }}>
                                                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem' }}>
                                                    <span style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', color: 'var(--ts, #374151)' }}>
                                                        <span style={{ width: 8, height: 8, borderRadius: '50%', background: item.color }} />
                                                        {item.name}
                                                    </span>
                                                    <span style={{ fontWeight: 700, color: 'var(--tp, #0F172A)' }}>
                                                        {item.value} ({pct}%)
                                                    </span>
                                                </div>
                                                <div style={{ height: 5, background: '#f1f5f9', borderRadius: 3, overflow: 'hidden' }}>
                                                    <div style={{ width: `${pct}%`, height: '100%', background: item.color, borderRadius: 3 }} />
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        </div>

                        {/* Receivables & Overdue Risk Exposure */}
                        <div className="foms-panel-card">
                            <div className="foms-panel-header">
                                <h3 className="foms-panel-title">
                                    <ShieldAlert size={16} style={{ color: '#DC2626' }} />
                                    <span>Receivables Risk & Settlement Health</span>
                                </h3>
                                <span className="foms-panel-subtitle">Health Index</span>
                            </div>

                            <div className="foms-exposure-container">
                                <div className="foms-exposure-bar-wrap">
                                    <div
                                        className="foms-exposure-bar-segment foms-exposure-bar-paid"
                                        style={{ width: `${paidPct}%` }}
                                        title={`Settled: ${paidPct}%`}
                                    />
                                    <div
                                        className="foms-exposure-bar-segment foms-exposure-bar-pending"
                                        style={{ width: `${pendingPct}%` }}
                                        title={`Pending: ${pendingPct}%`}
                                    />
                                    <div
                                        className="foms-exposure-bar-segment foms-exposure-bar-overdue"
                                        style={{ width: `${overduePct}%` }}
                                        title={`Overdue: ${overduePct}%`}
                                    />
                                </div>

                                <div className="foms-exposure-legend">
                                    <div className="foms-exposure-legend-item">
                                        <span className="foms-legend-dot" style={{ background: '#059669' }} />
                                        <span>Paid ({paidPct}%)</span>
                                    </div>
                                    <div className="foms-exposure-legend-item">
                                        <span className="foms-legend-dot" style={{ background: '#D97706' }} />
                                        <span>In-Term ({pendingPct}%)</span>
                                    </div>
                                    <div className="foms-exposure-legend-item">
                                        <span className="foms-legend-dot" style={{ background: '#DC2626' }} />
                                        <span>Overdue ({overduePct}%)</span>
                                    </div>
                                </div>

                                <div className="foms-exposure-stat-box">
                                    <div className="foms-stat-metric">
                                        <span className="foms-stat-label">Collection Rate</span>
                                        <span className="foms-stat-val" style={{ color: '#059669' }}>
                                            {collectionRate}%
                                        </span>
                                    </div>
                                    <div className="foms-stat-metric">
                                        <span className="foms-stat-label">Overdue Ratio</span>
                                        <span className="foms-stat-val" style={{ color: overduePct > 15 ? '#DC2626' : '#D97706' }}>
                                            {overduePct}%
                                        </span>
                                    </div>
                                    <div className="foms-stat-metric">
                                        <span className="foms-stat-label">Delinquent Clients</span>
                                        <span className="foms-stat-val" style={{ color: '#DC2626' }}>
                                            {(activeSummary.topOutstandingClients || []).filter(c => (c.overdueInvoicesCount || 0) > 0).length}
                                        </span>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* ── Client Financial Statuses Monitoring Table ── */}
                    <div className="table-card foms-table-card">
                        <div className="table-card-header">
                            <div>
                                <h3 className="table-card-title" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                    <Building size={18} style={{ color: 'var(--teal, #00A99D)' }} />
                                    <span>Client Financial Statuses &amp; Aging Monitor</span>
                                </h3>
                                <p style={{ fontSize: '0.78rem', color: 'var(--tt, #6B7280)', margin: '0.25rem 0 0' }}>
                                    {isCoordinator
                                        ? 'Scoped account balances, payment status tags, and overdue alerts for your managed clients (FR-011)'
                                        : 'Company-wide client balances, payment status tags, and aging brackets routed from FOMS'}
                                </p>
                            </div>

                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                                <div className="foms-table-tab-toggle" role="tablist">
                                    <button
                                        type="button"
                                        className={`foms-table-tab-btn ${tableTab === 'clients' ? 'active' : ''}`}
                                        onClick={() => {
                                            setTableTab('clients');
                                            setCurrentPage(1);
                                        }}
                                        data-testid="foms-tab-clients"
                                    >
                                        <Building size={13} />
                                        <span>Top Clients ({(activeSummary.topOutstandingClients || []).length})</span>
                                    </button>
                                    {activeSummary.recentInvoices && activeSummary.recentInvoices.length > 0 && (
                                        <button
                                            type="button"
                                            className={`foms-table-tab-btn ${tableTab === 'recent_invoices' ? 'active' : ''}`}
                                            onClick={() => {
                                                setTableTab('recent_invoices');
                                                setRecentInvoicesPage(1);
                                            }}
                                            data-testid="foms-tab-recent-invoices"
                                        >
                                            <FileText size={13} />
                                            <span>Recent Invoices ({activeSummary.recentInvoices.length})</span>
                                        </button>
                                    )}
                                    {!isCoordinator && (
                                        <button
                                            type="button"
                                            className={`foms-table-tab-btn ${tableTab === 'payments' ? 'active' : ''}`}
                                            onClick={() => {
                                                setTableTab('payments');
                                                setPaymentsPage(1);
                                                if (!['all', 'paid', 'pending', 'overdue'].includes(statusFilter)) {
                                                    setStatusFilter('all');
                                                }
                                            }}
                                            data-testid="foms-tab-payments"
                                        >
                                            <DollarSign size={13} />
                                            <span>Payments{paymentsTotalCount > 0 ? ` (${paymentsTotalCount})` : ''}</span>
                                        </button>
                                    )}
                                </div>
                                <span className="table-card-results-info">
                                    {tableTab === 'recent_invoices'
                                        ? `${filteredRecentInvoices.length} invoices`
                                        : tableTab === 'payments'
                                            ? `${paymentsTotalCount} payments`
                                            : `${filteredClients.length} of ${(activeSummary.topOutstandingClients || []).length} accounts`}
                                </span>
                            </div>
                        </div>

                        {/* Toolbar: Search + Sort row, followed by responsive filter chips */}
                        <div className="foms-table-controls">
                            <div className="foms-table-search-sort-row">
                                <div className="table-card-search-input-wrap" style={{ flex: '1 1 240px', maxWidth: 380, minWidth: 0 }}>
                                    <Search size={14} className="table-card-search-icon" />
                                    <input
                                        type="text"
                                        className="table-card-search-input"
                                        placeholder="Search client name or account ID..."
                                        value={searchQuery}
                                        onChange={e => {
                                            setSearchQuery(e.target.value);
                                            setCurrentPage(1);
                                            setRecentInvoicesPage(1);
                                            setPaymentsPage(1);
                                        }}
                                    />
                                </div>

                                <select
                                    className="dt-filter-select"
                                    value={sortBy}
                                    onChange={e => {
                                        setSortBy(e.target.value as any);
                                        setCurrentPage(1);
                                    }}
                                    style={{ flexShrink: 0 }}
                                >
                                    <option value="balance_desc">Highest Outstanding Balance</option>
                                    <option value="balance_asc">Lowest Outstanding Balance</option>
                                    <option value="overdue_desc">Most Overdue Invoices</option>
                                    <option value="name_asc">Client Name (A-Z)</option>
                                    <option value="date_asc">Nearest Due Date</option>
                                </select>
                            </div>

                            <div className="foms-filter-chips">
                                <button
                                    type="button"
                                    className={`foms-filter-chip ${statusFilter === 'all' ? 'active' : ''}`}
                                    onClick={() => {
                                        setStatusFilter('all');
                                        setCurrentPage(1);
                                    }}
                                >
                                    <span>All</span>
                                    <span className="foms-filter-chip-count">{(activeSummary.topOutstandingClients || []).length}</span>
                                </button>
                                <button
                                    type="button"
                                    className={`foms-filter-chip chip-overdue ${statusFilter === 'overdue' ? 'active' : ''}`}
                                    onClick={() => {
                                        setStatusFilter('overdue');
                                        setCurrentPage(1);
                                    }}
                                >
                                    <span>Overdue Only</span>
                                    <span className="foms-filter-chip-count">{(activeSummary.topOutstandingClients || []).filter(c => (c.overdueInvoicesCount || 0) > 0).length}</span>
                                </button>
                                <button
                                    type="button"
                                    className={`foms-filter-chip ${statusFilter === 'with_balance' ? 'active' : ''}`}
                                    onClick={() => {
                                        setStatusFilter('with_balance');
                                        setCurrentPage(1);
                                    }}
                                >
                                    <span>With Balance</span>
                                    <span className="foms-filter-chip-count">{(activeSummary.topOutstandingClients || []).filter(c => (c.outstandingBalance || 0) > 0).length}</span>
                                </button>
                                <button
                                    type="button"
                                    className={`foms-filter-chip chip-success ${statusFilter === 'paid' ? 'active' : ''}`}
                                    onClick={() => {
                                        setStatusFilter('paid');
                                        setCurrentPage(1);
                                    }}
                                >
                                    <span>Paid / Settled</span>
                                    <span className="foms-filter-chip-count">{(activeSummary.topOutstandingClients || []).filter(c => (c.latestStatus || '').toLowerCase() === 'paid').length}</span>
                                </button>
                                <button
                                    type="button"
                                    className={`foms-filter-chip ${statusFilter === 'disputed' ? 'active' : ''}`}
                                    onClick={() => {
                                        setStatusFilter('disputed');
                                        setCurrentPage(1);
                                    }}
                                >
                                    <span>Disputed</span>
                                    <span className="foms-filter-chip-count">{disputedCount}</span>
                                </button>
                                <button
                                    type="button"
                                    className={`foms-filter-chip ${statusFilter === 'due_soon' ? 'active' : ''}`}
                                    onClick={() => {
                                        setStatusFilter('due_soon');
                                        setCurrentPage(1);
                                    }}
                                >
                                    <span>Due Soon</span>
                                    <span className="foms-filter-chip-count">{dueSoonCount}</span>
                                </button>
                            </div>
                        </div>

                        {/* Table */}
                        <div className="table-card-wrap">
                            {tableTab === 'payments' && !isCoordinator ? (
                                <div className="foms-table-scroll">
                                    <table className="table-card-data-table foms-table" style={{ width: '100%', minWidth: 800 }} data-testid="foms-payments-table">
                                        <thead>
                                            <tr>
                                                <th>Invoice Number</th>
                                                <th>Client</th>
                                                <th>Amount Paid</th>
                                                <th>Outstanding Balance</th>
                                                <th>Payment Status</th>
                                                <th style={{ textAlign: 'right' }}>Payment Date</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {paymentsLoading ? (
                                                <tr>
                                                    <td colSpan={6} style={{ textAlign: 'center', padding: '2.5rem 1rem', color: 'var(--tt, #6B7280)' }}>
                                                        Loading payments...
                                                    </td>
                                                </tr>
                                            ) : payments.length === 0 ? (
                                                <tr>
                                                    <td colSpan={6} style={{ textAlign: 'center', padding: '3rem 1rem', color: 'var(--tt, #6B7280)' }}>
                                                        No payment records match the selected filter criteria.
                                                    </td>
                                                </tr>
                                            ) : (
                                                payments.map((p: any, idx: number) => {
                                                    const isPaid = String(p.paymentStatus || '').toLowerCase() === 'paid' || (p.outstandingBalance ?? 0) <= 0;
                                                    return (
                                                        <tr key={p.id || `${p.invoiceNumber}-${idx}`} data-testid="foms-payment-row">
                                                            <td>
                                                                <span style={{ fontWeight: 700, fontFamily: 'monospace' }}>{p.invoiceNumber || '—'}</span>
                                                            </td>
                                                            <td>
                                                                <div className="foms-client-name-group">
                                                                    <span className="foms-client-title">{p.clientName || '—'}</span>
                                                                    {p.clientAccountId && (
                                                                        <span className="foms-account-id-row"><span>{p.clientAccountId}</span></span>
                                                                    )}
                                                                </div>
                                                            </td>
                                                            <td>
                                                                <span className="foms-balance-amount" style={{ color: '#059669' }}>
                                                                    {p.amountPaid != null ? formatCurrency(p.amountPaid) : '—'}
                                                                </span>
                                                            </td>
                                                            <td>
                                                                <span className="foms-balance-amount" style={(p.outstandingBalance ?? 0) > 0 ? { color: '#0F172A' } : { color: '#6B7280' }}>
                                                                    {p.outstandingBalance != null ? formatCurrency(p.outstandingBalance) : '—'}
                                                                </span>
                                                            </td>
                                                            <td>
                                                                <span className={`foms-status-pill ${isPaid ? 'status-paid' : 'status-unpaid'}`}>
                                                                    {isPaid ? <CheckCircle2 size={11} /> : <AlertCircle size={11} />}
                                                                    <span>{p.paymentStatus || (isPaid ? 'Paid' : 'Unpaid')}</span>
                                                                </span>
                                                            </td>
                                                            <td style={{ textAlign: 'right' }}>
                                                                <span style={{ fontSize: '0.8125rem', color: 'var(--tt, #6B7280)' }}>
                                                                    {p.lastPaymentDate || p.lastUpdatedAt || p.updatedAt || p.paymentDate
                                                                        ? new Date(p.lastPaymentDate || p.lastUpdatedAt || p.updatedAt || p.paymentDate).toLocaleDateString('en-PH', { month: 'short', day: '2-digit', year: 'numeric' })
                                                                        : '—'}
                                                                </span>
                                                            </td>
                                                        </tr>
                                                    );
                                                })
                                            )}
                                        </tbody>
                                    </table>
                                </div>
                            ) : tableTab === 'recent_invoices' ? (
                                <table className="table-card-data-table foms-table" style={{ width: '100%', minWidth: 800 }}>
                                    <thead>
                                        <tr>
                                            <th>Invoice #</th>
                                            <th>Client Enterprise</th>
                                            <th>Invoice Status</th>
                                            <th>Payment Status</th>
                                            <th>Aging / Due Bucket</th>
                                            <th>Total Amount</th>
                                            <th>Outstanding Balance</th>
                                            <th style={{ textAlign: 'right' }}>Due Date &amp; Updated</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {paginatedRecentInvoices.length === 0 ? (
                                            <tr>
                                                <td colSpan={8} style={{ textAlign: 'center', padding: '3rem 1rem', color: 'var(--tt, #6B7280)' }}>
                                                    No recent invoice records match the selected filter criteria.
                                                </td>
                                            </tr>
                                        ) : (
                                            paginatedRecentInvoices.map(inv => {
                                                const isPaid = (inv.paymentStatus || '').toLowerCase() === 'paid' || inv.outstandingBalance <= 0;
                                                const isOverdue = (inv.dueStatus || '').toLowerCase() === 'overdue';
                                                return (
                                                    <tr key={inv.invoiceNumber} data-testid="foms-recent-invoice-row">
                                                        <td>
                                                            <span style={{ fontWeight: 700, fontFamily: 'monospace' }}>{inv.invoiceNumber}</span>
                                                        </td>
                                                        <td>
                                                            <div className="foms-client-name-group">
                                                                <span className="foms-client-title">{inv.clientName}</span>
                                                                {inv.clientAccountId && (
                                                                    <span className="foms-account-id-row"><span>{inv.clientAccountId}</span></span>
                                                                )}
                                                            </div>
                                                        </td>
                                                        <td>
                                                            <span className={`foms-status-pill status-${(inv.invoiceStatus || '').toLowerCase()}`}>
                                                                {inv.invoiceStatus || 'Sent'}
                                                            </span>
                                                        </td>
                                                        <td>
                                                            <span className={`foms-status-pill ${isPaid ? 'status-paid' : 'status-unpaid'}`}>
                                                                {isPaid ? <CheckCircle2 size={11} /> : <AlertCircle size={11} />}
                                                                <span>{isPaid ? 'Paid' : 'Unpaid'}</span>
                                                            </span>
                                                        </td>
                                                        <td>
                                                            <span className={`foms-overdue-chip ${isOverdue ? '' : 'foms-aging-normal'}`}>
                                                                {inv.agingBucket || (isOverdue ? 'Overdue' : 'Current')}
                                                            </span>
                                                        </td>
                                                        <td>
                                                            <span className="foms-balance-amount" style={{ color: '#475569' }}>
                                                                {inv.totalAmount != null ? formatCurrency(inv.totalAmount) : '—'}
                                                            </span>
                                                        </td>
                                                        <td>
                                                            <span className="foms-balance-amount" style={inv.outstandingBalance > 0 ? { color: '#0F172A' } : { color: '#6B7280' }}>
                                                                {formatCurrency(inv.outstandingBalance)}
                                                            </span>
                                                        </td>
                                                        <td style={{ textAlign: 'right' }}>
                                                            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2 }}>
                                                                <span style={{ fontSize: '0.8rem', color: isOverdue ? '#DC2626' : 'var(--tp)' }}>
                                                                    {inv.dueDate ? new Date(inv.dueDate).toLocaleDateString('en-US') : '—'}
                                                                </span>
                                                                {inv.timestamp && (
                                                                    <span style={{ fontSize: '0.7rem', color: 'var(--tt, #6B7280)' }}>
                                                                        Updated: {new Date(inv.timestamp).toLocaleDateString('en-US')}
                                                                    </span>
                                                                )}
                                                            </div>
                                                        </td>
                                                    </tr>
                                                );
                                            })
                                        )}
                                    </tbody>
                                </table>
                            ) : (
                                <table className="table-card-data-table foms-table" style={{ width: '100%', minWidth: 800 }}>
                                    <thead>
                                        <tr>
                                            <th>Client / Account</th>
                                            <th>Latest Payment Status</th>
                                            <th>Outstanding Balance</th>
                                            <th>Overdue Invoices</th>
                                            <th>Next Payment Due</th>
                                            <th style={{ textAlign: 'right' }}>Actions</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {paginatedClients.length === 0 ? (
                                            <tr>
                                                <td colSpan={6} style={{ textAlign: 'center', padding: '3rem 1rem', color: 'var(--tt, #6B7280)' }}>
                                                    {activeSummary.topOutstandingClients.length === 0 ? (
                                                        <>
                                                            <Building size={32} style={{ margin: '0 auto 0.75rem', display: 'block', opacity: 0.35 }} />
                                                            <div style={{ fontWeight: 600, fontSize: '0.95rem', color: 'var(--tp, #0F172A)' }}>No Client Financial Records Available</div>
                                                            <div style={{ fontSize: '0.82rem', marginTop: '0.25rem' }}>Real-time client balances and invoice payment statuses will appear here once synchronized from FOMS.</div>
                                                        </>
                                                    ) : (
                                                        <>
                                                            <AlertCircle size={24} style={{ margin: '0 auto 0.5rem', display: 'block', opacity: 0.5 }} />
                                                            No client accounts match the selected search or filter criteria.
                                                        </>
                                                    )}
                                                </td>
                                            </tr>
                                        ) : (
                                            paginatedClients.map(client => {
                                                const statusLower = (client.latestStatus || '').toLowerCase();
                                                const dueMeta = formatDueDateRelative(client.nextDueDate);
                                                const hasOverdue = (client.overdueInvoicesCount || 0) > 0;
                                                const isPaid = statusLower === 'paid' || client.outstandingBalance <= 0;

                                                return (
                                                    <tr key={client.clientAccountId}>
                                                        {/* Client Name & Account ID */}
                                                        <td>
                                                            <div className="foms-client-name-group">
                                                                <span className="foms-client-title">{client.clientName}</span>
                                                                <span className="foms-account-id-row">
                                                                    <span>{client.clientAccountId}</span>
                                                                    <button
                                                                        type="button"
                                                                        className="foms-copy-btn"
                                                                        onClick={e => handleCopyAccountId(client.clientAccountId, e)}
                                                                        title="Copy Account ID"
                                                                    >
                                                                        {copiedId === client.clientAccountId ? (
                                                                            <Check size={11} style={{ color: '#059669' }} />
                                                                        ) : (
                                                                            <Copy size={11} />
                                                                        )}
                                                                    </button>
                                                                </span>
                                                            </div>
                                                        </td>

                                                        {/* Latest Status Pill - Strict Binary Payment Status (FR-039) */}
                                                        <td>
                                                            {isPaid ? (
                                                                <span className="foms-status-pill status-paid" data-testid="foms-payment-status-paid">
                                                                    <CheckCircle2 size={11} />
                                                                    <span>Paid</span>
                                                                </span>
                                                            ) : (
                                                                <span
                                                                    className={`foms-status-pill ${hasOverdue ? 'status-overdue' : 'status-unpaid'}`}
                                                                    data-testid="foms-payment-status-unpaid"
                                                                >
                                                                    {hasOverdue ? <AlertCircle size={11} /> : <Clock size={11} />}
                                                                    <span>{hasOverdue ? 'Overdue' : (client.latestStatus || 'Unpaid')}</span>
                                                                </span>
                                                            )}
                                                        </td>

                                                        {/* Outstanding Balance */}
                                                        <td>
                                                            <span className="foms-balance-amount" style={client.outstandingBalance > 0 ? { color: '#0F172A' } : { color: '#6B7280' }}>
                                                                {formatCurrency(client.outstandingBalance)}
                                                            </span>
                                                        </td>

                                                        {/* Overdue Count */}
                                                        <td>
                                                            {hasOverdue ? (
                                                                <span className="foms-overdue-chip">
                                                                    <AlertCircle size={13} />
                                                                    <span>{client.overdueInvoicesCount} overdue</span>
                                                                </span>
                                                            ) : (
                                                                <span style={{ color: '#059669', fontSize: '0.78rem', fontWeight: 500 }}>
                                                                    0 overdue
                                                                </span>
                                                            )}
                                                        </td>

                                                        {/* Next Due Date */}
                                                        <td>
                                                            <div className="foms-due-date-cell">
                                                                <span className="foms-due-date-text">
                                                                    {client.nextDueDate
                                                                        ? new Date(client.nextDueDate).toLocaleDateString('en-US', {
                                                                            month: 'short',
                                                                            day: 'numeric',
                                                                            year: 'numeric',
                                                                        })
                                                                        : 'No pending dues'}
                                                                </span>
                                                                <span
                                                                    className={`foms-due-relative ${dueMeta.isOverdue
                                                                        ? 'is-overdue'
                                                                        : dueMeta.isUpcoming
                                                                            ? 'is-upcoming'
                                                                            : ''
                                                                        }`}
                                                                >
                                                                    {dueMeta.text}
                                                                </span>
                                                            </div>
                                                        </td>

                                                        {/* Quick Action Button */}
                                                        <td style={{ textAlign: 'right' }}>
                                                            <button
                                                                type="button"
                                                                className="foms-btn-action"
                                                                onClick={() => setSelectedClient(client)}
                                                            >
                                                                <Eye size={12} />
                                                                <span>Details</span>
                                                            </button>
                                                        </td>
                                                    </tr>
                                                );
                                            })
                                        )}
                                    </tbody>
                                </table>
                            )}
                        </div>

                        {/* Pagination Bar (Unified across Top Clients, Recent Invoices, Payments) */}
                        {tableTab === 'clients' && filteredClients.length > 0 && (
                            <div className="table-card-pagination-bar">
                                <span className="table-card-pagination-info">
                                    Showing {Math.min((currentPage - 1) * pageSize + 1, filteredClients.length)} to {Math.min(currentPage * pageSize, filteredClients.length)} of {filteredClients.length} accounts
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
                        {tableTab === 'recent_invoices' && filteredRecentInvoices.length > 0 && (
                            <div className="table-card-pagination-bar" data-testid="foms-recent-invoices-pagination">
                                <span className="table-card-pagination-info">
                                    Showing {Math.min((recentInvoicesPage - 1) * pageSize + 1, filteredRecentInvoices.length)} to {Math.min(recentInvoicesPage * pageSize, filteredRecentInvoices.length)} of {filteredRecentInvoices.length} invoices
                                </span>
                                <div className="table-card-pagination-controls">
                                    <div className="dt-page-btns" role="group" aria-label="Recent invoices page navigation">
                                        <button
                                            type="button"
                                            className="dt-page-btn dt-page-btn--icon"
                                            disabled={recentInvoicesPage === 1}
                                            onClick={() => setRecentInvoicesPage(p => Math.max(1, p - 1))}
                                            aria-label="Previous page"
                                            title="Previous page"
                                        >
                                            <ChevronLeft size={14} />
                                        </button>
                                        <span className="dt-page-btns-inner">
                                            {Array.from({ length: recentInvoicesTotalPages }, (_, i) => i + 1).map(pageNum => (
                                                <button
                                                    key={pageNum}
                                                    type="button"
                                                    className={`dt-page-btn ${recentInvoicesPage === pageNum ? 'dt-page-btn--active' : ''}`}
                                                    onClick={() => setRecentInvoicesPage(pageNum)}
                                                    aria-label={`Page ${pageNum}`}
                                                    aria-current={recentInvoicesPage === pageNum ? 'page' : undefined}
                                                >
                                                    {pageNum}
                                                </button>
                                            ))}
                                        </span>
                                        <button
                                            type="button"
                                            className="dt-page-btn dt-page-btn--icon"
                                            disabled={recentInvoicesPage === recentInvoicesTotalPages}
                                            onClick={() => setRecentInvoicesPage(p => Math.min(recentInvoicesTotalPages, p + 1))}
                                            aria-label="Next page"
                                            title="Next page"
                                        >
                                            <ChevronRight size={14} />
                                        </button>
                                    </div>
                                </div>
                            </div>
                        )}
                        {tableTab === 'payments' && !isCoordinator && payments.length > 0 && (
                            <div className="table-card-pagination-bar" data-testid="foms-payments-pagination">
                                <span className="table-card-pagination-info">
                                    Showing {Math.min((paymentsPage - 1) * pageSize + 1, paymentsTotalCount)} to {Math.min(paymentsPage * pageSize, paymentsTotalCount)} of {paymentsTotalCount} payments
                                </span>
                                <div className="table-card-pagination-controls">
                                    <div className="dt-page-btns" role="group" aria-label="Payments page navigation">
                                        <button
                                            type="button"
                                            className="dt-page-btn dt-page-btn--icon"
                                            disabled={paymentsPage <= 1 || paymentsLoading}
                                            onClick={() => setPaymentsPage(p => Math.max(1, p - 1))}
                                            aria-label="Previous payments page"
                                            title="Previous page"
                                        >
                                            <ChevronLeft size={14} />
                                        </button>
                                        <span className="dt-page-btns-inner">
                                            {Array.from({ length: Math.max(1, paymentsTotalPages) }, (_, i) => i + 1).map(pageNum => (
                                                <button
                                                    key={pageNum}
                                                    type="button"
                                                    className={`dt-page-btn ${paymentsPage === pageNum ? 'dt-page-btn--active' : ''}`}
                                                    disabled={paymentsLoading}
                                                    onClick={() => setPaymentsPage(pageNum)}
                                                    aria-label={`Payments page ${pageNum}`}
                                                    aria-current={paymentsPage === pageNum ? 'page' : undefined}
                                                >
                                                    {pageNum}
                                                </button>
                                            ))}
                                        </span>
                                        <button
                                            type="button"
                                            className="dt-page-btn dt-page-btn--icon"
                                            disabled={paymentsPage >= paymentsTotalPages || paymentsLoading}
                                            onClick={() => setPaymentsPage(p => Math.min(paymentsTotalPages, p + 1))}
                                            aria-label="Next payments page"
                                            title="Next page"
                                        >
                                            <ChevronRight size={14} />
                                        </button>
                                    </div>
                                </div>
                            </div>
                        )}
                    </div>

                    {/* ── Client Detail Modal / Drawer ── */}
                    {selectedClient && (
                        <FormModal
                            isOpen={!!selectedClient}
                            onClose={() => setSelectedClient(null)}
                            title={selectedClient.clientName}
                            subtitle={`Account #${selectedClient.clientAccountId} • Real-time Financial Exposure`}
                            size="md"
                            footer={
                                <>
                                    <button
                                        type="button"
                                        className="fm-btn fm-btn-cancel"
                                        onClick={() => setSelectedClient(null)}
                                    >
                                        Close
                                    </button>
                                    {onViewClientTasks && (
                                        <button
                                            type="button"
                                            className="fm-btn fm-btn-primary"
                                            onClick={() => {
                                                onViewClientTasks(selectedClient.clientName, selectedClient.clientAccountId);
                                                setSelectedClient(null);
                                            }}
                                        >
                                            <ExternalLink size={13} />
                                            <span>Find Related Tasks</span>
                                        </button>
                                    )}
                                </>
                            }
                        >
                            <div className="view-modal-meta foms-view-modal-meta">
                                <div className="view-modal-meta-item">
                                    <span className="view-modal-label">Outstanding Balance</span>
                                    <span className="view-modal-meta-value" style={{ color: 'var(--teal, #00A99D)', fontSize: '1.05rem' }}>
                                        {formatCurrency(selectedClient.outstandingBalance)}
                                    </span>
                                </div>
                                <div className="view-modal-meta-item">
                                    <span className="view-modal-label">Overdue Invoices</span>
                                    <span
                                        className="view-modal-meta-value"
                                        style={{
                                            color: selectedClient.overdueInvoicesCount > 0 ? 'var(--status-failed, #DC2626)' : 'var(--status-active, #059669)',
                                            fontSize: '1.05rem',
                                        }}
                                    >
                                        {selectedClient.overdueInvoicesCount}
                                    </span>
                                </div>
                                <div className="view-modal-meta-item">
                                    <span className="view-modal-label">Payment Status</span>
                                    <span className="view-modal-meta-value">
                                        {selectedClient.latestStatus}
                                    </span>
                                </div>
                                <div className="view-modal-meta-item">
                                    <span className="view-modal-label">Next Payment Due</span>
                                    <span className="view-modal-meta-value">
                                        {selectedClient.nextDueDate
                                            ? new Date(selectedClient.nextDueDate).toLocaleDateString('en-US', {
                                                month: 'short',
                                                day: 'numeric',
                                                year: 'numeric',
                                            })
                                            : 'None / Settled'}
                                    </span>
                                </div>
                            </div>

                            {/* Operational Recommendation Box */}
                            {selectedClient.overdueInvoicesCount > 0 ? (
                                <div className="foms-modal-advice-box risk-high" style={{ marginTop: 14 }}>
                                    <ShieldAlert size={20} style={{ flexShrink: 0, marginTop: 2 }} />
                                    <div>
                                        <div style={{ fontWeight: 700, marginBottom: 2 }}>High Exposure Alert</div>
                                        <div>
                                            This client has {selectedClient.overdueInvoicesCount} overdue invoice(s) totaling{' '}
                                            <strong>{formatCurrency(selectedClient.outstandingBalance)}</strong>. A Collection Follow-up task in STARS may be required or already routed to an Operations Coordinator.
                                        </div>
                                    </div>
                                </div>
                            ) : (
                                <div className="foms-modal-advice-box risk-ok" style={{ marginTop: 14 }}>
                                    <CheckCircle2 size={20} style={{ flexShrink: 0, marginTop: 2 }} />
                                    <div>
                                        <div style={{ fontWeight: 700, marginBottom: 2 }}>Good Financial Standing</div>
                                        <div>
                                            Account has 0 overdue invoices. Outstanding amounts are within standard settlement credit terms.
                                        </div>
                                    </div>
                                </div>
                            )}
                        </FormModal>
                    )}
                </>
            )}
        </div>
    );
};

export default FomsFinancialMetricsView;
