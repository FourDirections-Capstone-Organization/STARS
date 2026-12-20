/**
 * Types and interfaces for Integration 4: FOMS Client Account Sync → STARS Reference Data
 */

import type { TaskCreationIntegrationContext } from '../../types/taskCreationIntegration';

export interface FomsClientAccount {
    id: string;
    clientAccountId: string;
    clientName: string;
    contactPerson?: string | null;
    contactNumber?: string | null;
    email?: string | null;
    address?: string | null;
    tinId?: string | null;
    accountHandlerEmployeeNumber?: string | null;
    accountHandlerUserId?: string | null;
    accountHandlerName?: string | null;
    status: 'Active' | 'Inactive' | string;
    /** Legacy STARS-side assignment (FR-011). Still returned by the API but no longer shown (Defect #100). */
    assignedCoordinatorId?: string | null;
    assignedCoordinatorName?: string | null;
    lastSyncedAt: string;
    createdAt?: string;
    updatedAt?: string;
}

/** Defect #100: the Account Handler synced from FOMS (matched STARS user name, else the raw FOMS value). */
export const getAccountHandlerLabel = (client: Pick<FomsClientAccount, 'accountHandlerName' | 'accountHandlerEmployeeNumber'>): string =>
    client.accountHandlerName?.trim() || client.accountHandlerEmployeeNumber?.trim() || 'Unassigned';

export interface ClientAccountsListProps {
    clients?: FomsClientAccount[];
    loading?: boolean;
    userRole?: string;
    currentUserId?: string;
    onRefresh?: () => void;
    onViewClientDetails?: (client: FomsClientAccount) => void;
    onCreateTask?: (client: FomsClientAccount) => void;
    showFilters?: boolean;
}

export interface ClientDetailModalProps {
    isOpen: boolean;
    client: FomsClientAccount | null;
    userRole?: string;
    onClose: () => void;
    onCreateTask?: (client: FomsClientAccount) => void;
}

export interface TaskFormProps {
    initialClient?: FomsClientAccount | null;
    availableClients?: FomsClientAccount[];
    onCancel?: () => void;
    onSubmit?: (taskData: any) => Promise<any> | void;
    isSubmitting?: boolean;
}

export interface TaskCreateModalProps {
    isOpen: boolean;
    initialClient?: FomsClientAccount | null;
    availableClients?: FomsClientAccount[];
    onClose: () => void;
    onSubmit?: (taskData: any) => Promise<any> | void;
}

export interface ClientManagementViewProps {
    initialClientAccountId?: string | null;
    userRole?: string;
    currentUserId?: string;
    onOpenTask?: (taskId: string) => void;
    showHeader?: boolean;
    fallbackClients?: FomsClientAccount[];
    onNavigateToCreateTask?: (ctx: TaskCreationIntegrationContext) => void;
}
