import React, { useState, useMemo, useEffect } from 'react';
import {
    Search,
    RefreshCw,
    UserPlus,
    UserCheck,
    Eye,
    PlusCircle,
    Building2,
    Lock,
    Shield,
    X,
    ChevronLeft,
    ChevronRight,
    LayoutGrid,
    List,
    Mail,
    Phone,
    MapPin,
} from 'lucide-react';
import { FomsClientAccount, ClientAccountsListProps } from './types';
import { ActionsDropdown, DropdownAction } from '../ui/DataTable';
import { getTabAuthItem } from '../Auth/authRedirect';
import '../ui/DataTable.css';
import './ClientManagement.css';

export const ClientAccountsList: React.FC<ClientAccountsListProps> = ({
    clients = [],
    loading = false,
    userRole,
    currentUserId,
    onRefresh,
    onViewClientDetails,
    onAssignCoordinator,
    onCreateTask,
    showFilters = true,
}) => {
    const [searchQuery, setSearchQuery] = useState('');
    const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive' | 'unassigned'>('all');
    const [viewMode, setViewMode] = useState<'table' | 'card'>('table');
    const [currentPage, setCurrentPage] = useState(1);
    const pageSize = 8;

    const currentUserRole = userRole || getTabAuthItem('userRole') || getTabAuthItem('role') || 'Manager';
    const isManager = currentUserRole.toLowerCase() === 'manager' ||
        currentUserRole.toLowerCase() === 'systemadmin' ||
        currentUserRole.toLowerCase() === 'opadmin' ||
        currentUserRole.toLowerCase() === 'director';
    const isCoordinator = currentUserRole.toLowerCase() === 'coordinator';

    // Filter clients
    const filteredClients = useMemo(() => {
        let list = [...clients];

        // Coordinator Scoping safety check (FR-011): if current user is Coordinator and coordinator ID provided,
        // ensure client list is restricted to their assigned accounts if not already scoped by backend
        if (isCoordinator && currentUserId) {
            const normalizedUserId = currentUserId.trim().toLowerCase();
            list = list.filter(c => (c.assignedCoordinatorId || '').trim().toLowerCase() === normalizedUserId);
        }

        if (statusFilter === 'active') {
            list = list.filter(c => String(c.status).toLowerCase() === 'active');
        } else if (statusFilter === 'inactive') {
            list = list.filter(c => String(c.status).toLowerCase() === 'inactive');
        } else if (statusFilter === 'unassigned') {
            list = list.filter(c => !c.assignedCoordinatorId || !c.assignedCoordinatorName || c.assignedCoordinatorName === 'Unassigned');
        }

        if (searchQuery.trim()) {
            const q = searchQuery.toLowerCase().trim();
            list = list.filter(c =>
                c.clientAccountId?.toLowerCase().includes(q) ||
                c.clientName?.toLowerCase().includes(q) ||
                c.contactPerson?.toLowerCase().includes(q) ||
                c.email?.toLowerCase().includes(q) ||
                c.address?.toLowerCase().includes(q) ||
                c.tinId?.toLowerCase().includes(q) ||
                c.assignedCoordinatorName?.toLowerCase().includes(q)
            );
        }

        return list;
    }, [clients, isCoordinator, currentUserId, statusFilter, searchQuery]);

    const totalPages = Math.max(1, Math.ceil(filteredClients.length / pageSize));
    const paginatedClients = useMemo(() => {
        const startIndex = (currentPage - 1) * pageSize;
        return filteredClients.slice(startIndex, startIndex + pageSize);
    }, [filteredClients, currentPage, pageSize]);

    useEffect(() => {
        setCurrentPage(1);
    }, [searchQuery, statusFilter]);

    useEffect(() => {
        if (currentPage > totalPages) {
            setCurrentPage(1);
        }
    }, [totalPages, currentPage]);

    return (
        <div className="table-card foms-table-card" style={{ width: '100%' }}>
            <div className="table-card-header">
                <div>
                    <h3 className="table-card-title" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                        <Building2 size={18} style={{ color: 'var(--teal, #00A99D)' }} />
                        <span>Synchronized Client Accounts</span>
                    </h3>
                    <p style={{ fontSize: '0.78rem', color: 'var(--tt, #6B7280)', margin: '0.25rem 0 0' }}>
                        Read-only FOMS master client accounts &amp; assigned STARS coordinators
                    </p>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                    <span className="table-card-results-info">
                        {filteredClients.length} of {clients.length} accounts
                    </span>
                    <div className="client-view-toggle" role="group" aria-label="Client accounts view mode">
                        <button
                            type="button"
                            className={`client-view-toggle-btn ${viewMode === 'table' ? 'active' : ''}`}
                            onClick={() => setViewMode('table')}
                            data-testid="client-view-table-btn"
                            title="Table view"
                        >
                            <List size={13} />
                            <span>Table</span>
                        </button>
                        <button
                            type="button"
                            className={`client-view-toggle-btn ${viewMode === 'card' ? 'active' : ''}`}
                            onClick={() => setViewMode('card')}
                            data-testid="client-view-card-btn"
                            title="Card view"
                        >
                            <LayoutGrid size={13} />
                            <span>Card</span>
                        </button>
                    </div>
                    {onRefresh && (
                        <button
                            type="button"
                            className="btn-client-action"
                            onClick={onRefresh}
                            disabled={loading}
                            data-testid="refresh-clients-btn"
                            title="Refresh from STARS Reference Store"
                        >
                            <RefreshCw size={13} className={loading ? 'spin' : ''} />
                            Refresh
                        </button>
                    )}
                </div>
            </div>

            {/* Filter and Search Bar */}
            {showFilters && (
                <div className="foms-table-controls">
                    <div className="foms-table-search-sort-row">
                        <div className="table-card-search-input-wrap" style={{ flex: '1 1 240px', maxWidth: 400, minWidth: 0 }}>
                            <Search size={14} className="table-card-search-icon" />
                            <input
                                type="text"
                                className="table-card-search-input"
                                data-testid="client-search-input"
                                placeholder="Search client ID, name, contact, or address..."
                                value={searchQuery}
                                onChange={e => setSearchQuery(e.target.value)}
                            />
                            {searchQuery && (
                                <button
                                    type="button"
                                    onClick={() => setSearchQuery('')}
                                    style={{
                                        position: 'absolute',
                                        right: 8,
                                        background: 'none',
                                        border: 'none',
                                        cursor: 'pointer',
                                        color: '#94a3b8',
                                    }}
                                    aria-label="Clear search"
                                >
                                    <X size={14} />
                                </button>
                            )}
                        </div>
                    </div>

                    <div className="foms-filter-chips">
                        <button
                            type="button"
                            className={`foms-filter-chip ${statusFilter === 'all' ? 'active' : ''}`}
                            onClick={() => setStatusFilter('all')}
                            data-testid="filter-all"
                        >
                            <span>All</span>
                            <span className="foms-filter-chip-count">{clients.length}</span>
                        </button>
                        <button
                            type="button"
                            className={`foms-filter-chip chip-success ${statusFilter === 'active' ? 'active' : ''}`}
                            onClick={() => setStatusFilter('active')}
                            data-testid="filter-active"
                        >
                            <span>Active</span>
                            <span className="foms-filter-chip-count">{clients.filter(c => String(c.status).toLowerCase() === 'active').length}</span>
                        </button>
                        <button
                            type="button"
                            className={`foms-filter-chip ${statusFilter === 'inactive' ? 'active' : ''}`}
                            onClick={() => setStatusFilter('inactive')}
                            data-testid="filter-inactive"
                        >
                            <span>Inactive</span>
                            <span className="foms-filter-chip-count">{clients.filter(c => String(c.status).toLowerCase() === 'inactive').length}</span>
                        </button>
                        {isManager && (
                            <button
                                type="button"
                                className={`foms-filter-chip ${statusFilter === 'unassigned' ? 'active' : ''}`}
                                onClick={() => setStatusFilter('unassigned')}
                                data-testid="filter-unassigned"
                            >
                                <span>Unassigned</span>
                                <span className="foms-filter-chip-count">{clients.filter(c => !c.assignedCoordinatorId || !c.assignedCoordinatorName || c.assignedCoordinatorName === 'Unassigned').length}</span>
                            </button>
                        )}
                    </div>
                </div>
            )}

            {/* Read-Only Helper Tooltip / Notice */}
            <div
                className="foms-master-notice"
                data-testid="foms-master-notice"
                title="Client account master data is managed in FOMS."
                style={{ margin: '0 20px 14px' }}
            >
                <Lock size={15} className="foms-master-notice-icon" />
                <span>
                    <strong>Data Notice:</strong> Client accounts are managed in Finance Operation Management System.
                </span>
            </div>

            {/* Client Accounts Table or Card View */}
            {viewMode === 'card' ? (
                <div className="client-cards-container" data-testid="client-accounts-cards">
                    {loading && clients.length === 0 ? (
                        <div className="client-cards-empty">
                            <RefreshCw size={20} className="spin" style={{ margin: '0 auto 8px' }} />
                            <div>Loading synchronized client reference records...</div>
                        </div>
                    ) : filteredClients.length === 0 ? (
                        <div className="client-cards-empty">
                            <Building2 size={24} style={{ margin: '0 auto 8px', opacity: 0.5 }} />
                            <div>No client accounts found matching your query.</div>
                        </div>
                    ) : (
                        <div className="client-cards-grid">
                            {paginatedClients.map(client => {
                                const isActive = String(client.status).toLowerCase() === 'active';
                                const isUnassigned = !client.assignedCoordinatorId ||
                                    !client.assignedCoordinatorName ||
                                    client.assignedCoordinatorName === 'Unassigned';

                                return (
                                    <div key={client.clientAccountId} className="client-account-card" data-testid={`client-card-${client.clientAccountId}`}>
                                        <div className="client-account-card-top">
                                            <span className="client-id-badge" title="Master Unique Key">
                                                {client.clientAccountId}
                                            </span>
                                            <span
                                                className={`status-pill ${isActive ? 'active' : 'inactive'}`}
                                                data-testid={`card-status-pill-${client.clientAccountId}`}
                                            >
                                                <span className="status-pill-dot" />
                                                {client.status || 'Active'}
                                            </span>
                                        </div>

                                        <div className="client-account-card-body">
                                            <h4
                                                className="client-account-card-name"
                                                onClick={() => onViewClientDetails && onViewClientDetails(client)}
                                                title="Click to view read-only master profile"
                                            >
                                                {client.clientName}
                                            </h4>
                                            {client.address && (
                                                <div className="client-account-card-meta" title={client.address}>
                                                    <MapPin size={12} style={{ flexShrink: 0, marginTop: 2 }} />
                                                    <span>{client.address}</span>
                                                </div>
                                            )}
                                            <div className="client-account-card-contact">
                                                <div className="client-account-card-meta">
                                                    <UserCheck size={12} style={{ flexShrink: 0 }} />
                                                    <span>{client.contactPerson || 'No contact person'}</span>
                                                </div>
                                                {client.contactNumber && (
                                                    <div className="client-account-card-meta">
                                                        <Phone size={12} style={{ flexShrink: 0 }} />
                                                        <span>{client.contactNumber}</span>
                                                    </div>
                                                )}
                                                {client.email && (
                                                    <div className="client-account-card-meta">
                                                        <Mail size={12} style={{ flexShrink: 0 }} />
                                                        <span>{client.email}</span>
                                                    </div>
                                                )}
                                                <div className="client-account-card-meta">
                                                    <span style={{ fontWeight: 600, color: '#64748b' }}>TIN:</span>
                                                    <span>{client.tinId || '—'}</span>
                                                </div>
                                            </div>
                                        </div>

                                        <div className="client-account-card-coordinator">
                                            <span className="client-account-card-coord-label">Managing Coordinator</span>
                                            {isUnassigned ? (
                                                isManager && onAssignCoordinator ? (
                                                    <button
                                                        type="button"
                                                        className="btn-assign-coordinator"
                                                        onClick={() => onAssignCoordinator(client)}
                                                        data-testid={`card-assign-coordinator-btn-${client.clientAccountId}`}
                                                    >
                                                        <UserPlus size={12} />
                                                        Assign Coordinator
                                                    </button>
                                                ) : (
                                                    <span style={{ color: '#94a3b8', fontSize: '0.78rem' }}>Unassigned</span>
                                                )
                                            ) : (
                                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                                                    <span className="assignment-badge assigned">
                                                        <UserCheck size={12} />
                                                        {client.assignedCoordinatorName}
                                                    </span>
                                                    {isManager && onAssignCoordinator && (
                                                        <button
                                                            type="button"
                                                            className="btn-reassign"
                                                            onClick={() => onAssignCoordinator(client)}
                                                            style={{ marginLeft: 0 }}
                                                        >
                                                            Reassign
                                                        </button>
                                                    )}
                                                </div>
                                            )}
                                        </div>

                                        <div className="client-account-card-actions">
                                            {onViewClientDetails && (
                                                <button
                                                    type="button"
                                                    className="btn-client-action"
                                                    onClick={() => onViewClientDetails(client)}
                                                >
                                                    <Eye size={13} />
                                                    View Details
                                                </button>
                                            )}
                                            {onCreateTask && isActive && (
                                                <button
                                                    type="button"
                                                    className="btn-client-action primary"
                                                    onClick={() => onCreateTask(client)}
                                                >
                                                    <PlusCircle size={13} />
                                                    New Task
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            ) : (
            <div className="table-card-scroll">
                <table className="table-card-data-table" style={{ minWidth: 880 }} data-testid="client-accounts-table">
                    <thead>
                        <tr>
                            <th>Client ID</th>
                            <th>Client Name</th>
                            <th>TIN ID</th>
                            <th>Contact Person</th>
                            <th>Status</th>
                            <th>Managing Coordinator</th>
                            <th style={{ width: 76, textAlign: 'center' }}>Actions</th>
                        </tr>
                    </thead>
                    <tbody>
                        {loading && clients.length === 0 ? (
                            <tr>
                                <td colSpan={7} style={{ textAlign: 'center', padding: '2.5rem', color: '#64748b' }}>
                                    <RefreshCw size={20} className="spin" style={{ margin: '0 auto 8px' }} />
                                    <div>Loading synchronized client reference records...</div>
                                </td>
                            </tr>
                        ) : filteredClients.length === 0 ? (
                            <tr>
                                <td colSpan={7} style={{ textAlign: 'center', padding: '2.5rem', color: '#64748b' }}>
                                    <Building2 size={24} style={{ margin: '0 auto 8px', opacity: 0.5 }} />
                                    <div>No client accounts found matching your query.</div>
                                </td>
                            </tr>
                        ) : (
                            paginatedClients.map(client => {
                                const isActive = String(client.status).toLowerCase() === 'active';
                                const isUnassigned = !client.assignedCoordinatorId ||
                                    !client.assignedCoordinatorName ||
                                    client.assignedCoordinatorName === 'Unassigned';

                                return (
                                    <tr key={client.clientAccountId} data-testid={`client-row-${client.clientAccountId}`}>
                                        {/* Client Account ID */}
                                        <td>
                                            <span className="client-id-badge" title="Master Unique Key">
                                                {client.clientAccountId}
                                            </span>
                                        </td>

                                        {/* Client Name */}
                                        <td>
                                            <div style={{ display: 'flex', flexDirection: 'column' }}>
                                                <span
                                                    style={{ fontWeight: 600, color: '#0f172a', cursor: 'pointer' }}
                                                    onClick={() => onViewClientDetails && onViewClientDetails(client)}
                                                    title="Click to view read-only master profile"
                                                >
                                                    {client.clientName}
                                                </span>
                                                {client.address && (
                                                    <span style={{ fontSize: '0.72rem', color: '#64748b', maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={client.address}>
                                                        {client.address}
                                                    </span>
                                                )}
                                            </div>
                                        </td>

                                        {/* TIN ID */}
                                        <td>
                                            <span style={{ fontSize: '0.82rem', color: '#334155', fontFamily: 'monospace' }}>
                                                {client.tinId || '—'}
                                            </span>
                                        </td>

                                        {/* Contact Person */}
                                        <td>
                                            <div style={{ display: 'flex', flexDirection: 'column' }}>
                                                <span style={{ fontSize: '0.82rem', color: '#1e293b' }}>
                                                    {client.contactPerson || '—'}
                                                </span>
                                                {client.contactNumber && (
                                                    <span style={{ fontSize: '0.72rem', color: '#64748b' }}>
                                                        {client.contactNumber}
                                                    </span>
                                                )}
                                                {client.email && (
                                                    <span style={{ fontSize: '0.72rem', color: '#64748b' }}>
                                                        {client.email}
                                                    </span>
                                                )}
                                            </div>
                                        </td>

                                        {/* Status Pill: Green for Active, Gray for Inactive */}
                                        <td>
                                            <span
                                                className={`status-pill ${isActive ? 'active' : 'inactive'}`}
                                                data-testid={`status-pill-${client.clientAccountId}`}
                                            >
                                                <span className="status-pill-dot" />
                                                {isActive ? 'Active' : 'Inactive'}
                                            </span>
                                        </td>

                                        {/* Managing Coordinator */}
                                        <td>
                                            {isUnassigned ? (
                                                isManager && onAssignCoordinator ? (
                                                    <button
                                                        type="button"
                                                        className="btn-assign-coordinator"
                                                        onClick={() => onAssignCoordinator(client)}
                                                        data-testid="assign-coordinator-btn"
                                                        title="Assign Managing Coordinator (FR-011)"
                                                        style={{ whiteSpace: 'nowrap' }}
                                                    >
                                                        <UserPlus size={12} />
                                                        Assign Coordinator
                                                    </button>
                                                ) : (
                                                    <span style={{ color: '#94a3b8', fontSize: '0.78rem' }}>—</span>
                                                )
                                            ) : (
                                                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'nowrap', whiteSpace: 'nowrap' }}>
                                                    <span
                                                        className="assignment-badge assigned"
                                                        data-testid={`assigned-badge-${client.clientAccountId}`}
                                                        style={{ whiteSpace: 'nowrap' }}
                                                    >
                                                        <UserCheck size={12} />
                                                        {client.assignedCoordinatorName}
                                                    </span>

                                                    {isManager && onAssignCoordinator && (
                                                        <button
                                                            type="button"
                                                            className="btn-reassign"
                                                            onClick={() => onAssignCoordinator(client)}
                                                            data-testid="reassign-coordinator-btn"
                                                            title="Reassign Coordinator"
                                                            style={{ whiteSpace: 'nowrap' }}
                                                        >
                                                            Reassign
                                                        </button>
                                                    )}
                                                </div>
                                            )}
                                        </td>

                                        {/* Actions */}
                                        <td style={{ width: 76, textAlign: 'center', whiteSpace: 'nowrap' }}>
                                            {(() => {
                                                const rowActions: DropdownAction[] = [];
                                                if (onViewClientDetails) {
                                                    rowActions.push({
                                                        label: 'View Details',
                                                        icon: <Eye size={13} />,
                                                        onClick: () => onViewClientDetails(client),
                                                    });
                                                }
                                                if (onCreateTask && isActive) {
                                                    rowActions.push({
                                                        label: 'New Task',
                                                        icon: <PlusCircle size={13} />,
                                                        onClick: () => onCreateTask(client),
                                                    });
                                                }

                                                return rowActions.length > 0 ? (
                                                    <div style={{ display: 'inline-flex', justifyContent: 'center' }}>
                                                        <ActionsDropdown actions={rowActions} />
                                                    </div>
                                                ) : null;
                                            })()}
                                        </td>
                                    </tr>
                                );
                            })
                        )}
                    </tbody>
                </table>
            </div>
            )}

            {/* Pagination Bar */}
            {filteredClients.length > 0 && (
                <div className="table-card-pagination-bar" data-testid="client-accounts-pagination">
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
        </div>
    );
};

export default ClientAccountsList;
