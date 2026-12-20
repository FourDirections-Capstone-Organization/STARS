import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
    Building2,
    CheckCircle2,
    AlertCircle,
    RefreshCw,
} from 'lucide-react';
import api from '../../api';
import { useToast } from '../Toast/Toast';
import ClientAccountsList from './ClientAccountsList';
import ClientDetailModal from './ClientDetailModal';
import TaskCreateModal from './TaskCreateModal';
import { FomsClientAccount, ClientManagementViewProps } from './types';
import StatusCard from '../StatusCard/StatusCard';
import { getTabAuthItem } from '../Auth/authRedirect';
import './ClientManagement.css';

export const ClientManagementView: React.FC<ClientManagementViewProps> = ({
    initialClientAccountId,
    userRole,
    currentUserId,
    onOpenTask,
    showHeader = true,
    fallbackClients = [],
    onNavigateToCreateTask,
}) => {
    const [clients, setClients] = useState<FomsClientAccount[]>([]);
    const [hasFetched, setHasFetched] = useState<boolean>(false);
    const [loading, setLoading] = useState<boolean>(true);
    const [refreshing, setRefreshing] = useState<boolean>(false);
    const [error, setError] = useState<string | null>(null);

    // Modal & Drawer States
    const [selectedDetailClient, setSelectedDetailClient] = useState<FomsClientAccount | null>(null);
    const [taskCreateClient, setTaskCreateClient] = useState<FomsClientAccount | null>(null);
    const [isTaskModalOpen, setIsTaskModalOpen] = useState<boolean>(false);

    const { success: toastSuccess, error: toastError } = useToast();

    // Determine Role
    const effectiveRole = userRole || getTabAuthItem('userRole') || getTabAuthItem('role') || 'Manager';
    const effectiveUserId = currentUserId || getTabAuthItem('userId') || '';

    // Fetch Role-Scoped Clients from Backend (GET /api/foms-integration/clients)
    const fetchClients = useCallback(async (silent = false, forceSync = false) => {
        if (!silent) setLoading(true);
        else setRefreshing(true);

        try {
            const queryParams: Record<string, string> = {};
            if (effectiveRole) queryParams.role = effectiveRole;
            if (effectiveUserId) queryParams.coordinatorId = effectiveUserId;
            if (forceSync) queryParams.forceSync = 'true';

            // api.get(url, params) already wraps the 2nd argument in { params }
            const res = await api.get('/api/foms-integration/clients', queryParams);

            const rawData = res.data?.data?.items ?? res.data?.data ?? res.data?.items ?? res.data ?? [];
            if (Array.isArray(rawData)) {
                // Deduplicate client numbers (clientAccountId) keeping the most recently updated/synced record
                const dedupedMap = new Map<string, FomsClientAccount>();
                for (const item of rawData) {
                    const key = String(item.clientAccountId ?? item.id ?? '').trim().toUpperCase();
                    if (!key) continue;
                    const existing = dedupedMap.get(key);
                    if (!existing) {
                        dedupedMap.set(key, item);
                    } else {
                        const existingTime = new Date(existing.updatedAt || existing.lastSyncedAt || 0).getTime();
                        const itemTime = new Date(item.updatedAt || item.lastSyncedAt || 0).getTime();
                        if (itemTime > existingTime) {
                            dedupedMap.set(key, item);
                        }
                    }
                }
                const deduped = Array.from(dedupedMap.values());
                setClients(deduped);
                setHasFetched(true);
                setError(null);
                if (forceSync) toastSuccess(`Client accounts refreshed from FOMS (${deduped.length} synced).`);

                // If initialClientAccountId was passed (e.g. from notification click), auto-select it
                if (initialClientAccountId) {
                    const match = deduped.find(c => c.clientAccountId === initialClientAccountId);
                    if (match) {
                        setSelectedDetailClient(match);
                    }
                }
            }
        } catch (err: any) {
            console.warn('[FOMS] Failed to fetch client accounts:', err);
            if (forceSync) toastError(err.response?.data?.message || 'Failed to refresh client accounts from FOMS.');
            if (fallbackClients.length === 0) {
                setError(err.response?.data?.message || 'Failed to load client accounts from FOMS integration.');
            }
        } finally {
            setLoading(false);
            setRefreshing(false);
        }
    }, [effectiveRole, effectiveUserId, initialClientAccountId]);

    useEffect(() => {
        fetchClients(false);
    }, [fetchClients]);

    const effectiveClients = useMemo(
        () => (hasFetched || clients.length > 0 ? clients : fallbackClients),
        [hasFetched, clients, fallbackClients]
    );

    // KPI Metrics calculation
    const kpiMetrics = useMemo(() => {
        const total = effectiveClients.length;
        const active = effectiveClients.filter(c => String(c.status).toLowerCase() === 'active').length;
        const inactive = effectiveClients.filter(c => String(c.status).toLowerCase() === 'inactive').length;

        return { total, active, inactive };
    }, [effectiveClients]);

    return (
        <div className="client-mgmt-container" data-testid="client-management-view">
            {/* Header Bar */}
            {showHeader && (
                <div className="foms-header-bar" style={{ marginBottom: 0 }}>
                    <div className="foms-header-title-group">
                        <div className="foms-title-row">
                            <h2 className="foms-title">FOMS Client Reference Data & Management</h2>
                            <span className="foms-badge-m2m">M2M Inbound Sync</span>
                        </div>
                        <p className="foms-subtitle">
                            Automated synchronization pipeline between FOMS corporate master records and STARS operational reference data.
                        </p>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                        <button
                            type="button"
                            className="btn-client-action"
                            onClick={() => fetchClients(false, true)}
                            disabled={loading || refreshing}
                            title="Refresh from STARS reference database"
                        >
                            <RefreshCw size={13} className={loading || refreshing ? 'spin' : ''} />
                            Sync Refresh
                        </button>
                    </div>
                </div>
            )}

            {/* KPI Summary Cards */}
            <div className="stats-row" style={{ padding: 0, marginBottom: 20 }}>
                <StatusCard
                    icon={<Building2 size={20} strokeWidth={2.3} />}
                    variant="teal"
                    label="TOTAL SYNCED CLIENTS"
                    value={kpiMetrics.total}
                    subtext="Reference master records"
                />
                <StatusCard
                    icon={<CheckCircle2 size={20} strokeWidth={2.3} />}
                    variant="success"
                    label="ACTIVE CLIENTS"
                    value={kpiMetrics.active}
                    subtext="Eligible for task creation"
                />
                <StatusCard
                    icon={<AlertCircle size={20} strokeWidth={2.3} />}
                    variant="info"
                    label="INACTIVE ACCOUNTS"
                    value={kpiMetrics.inactive}
                    subtext="Task creation blocked (Gate)"
                />
            </div>

            {/* Client Accounts Table */}
            <ClientAccountsList
                clients={effectiveClients}
                loading={loading}
                userRole={effectiveRole}
                currentUserId={effectiveUserId}
                onRefresh={() => fetchClients(false)}
                onViewClientDetails={client => setSelectedDetailClient(client)}
                onCreateTask={client => {
                    if (onNavigateToCreateTask) {
                        onNavigateToCreateTask({ source: 'foms_client', client, availableClients: clients });
                        return;
                    }
                    setTaskCreateClient(client);
                    setIsTaskModalOpen(true);
                }}
            />

            {/* Client Detail Modal */}
            <ClientDetailModal
                isOpen={Boolean(selectedDetailClient)}
                client={selectedDetailClient}
                userRole={effectiveRole}
                onClose={() => setSelectedDetailClient(null)}
                onCreateTask={client => {
                    setSelectedDetailClient(null);
                    if (onNavigateToCreateTask) {
                        onNavigateToCreateTask({ source: 'foms_client', client, availableClients: clients });
                        return;
                    }
                    setTaskCreateClient(client);
                    setIsTaskModalOpen(true);
                }}
            />

            {/* Task Creation Modal with Inactive Check */}
            <TaskCreateModal
                isOpen={isTaskModalOpen}
                initialClient={taskCreateClient}
                availableClients={clients}
                onClose={() => {
                    setIsTaskModalOpen(false);
                    setTaskCreateClient(null);
                }}
                onSubmit={async (taskData) => {
                    toastSuccess(`Task "${taskData.title}" created successfully.`);
                    if (onOpenTask && taskData.clientAccountId) {
                        onOpenTask(taskData.clientAccountId);
                    }
                }}
            />
        </div>
    );
};

export default ClientManagementView;
