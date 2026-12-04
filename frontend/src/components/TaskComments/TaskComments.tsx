import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
    Send, X, Paperclip, Loader2, AlertCircle, CheckCircle2,
    Pencil, Trash2, FileText, Download, Truck, AlertTriangle, FileCheck, ShieldAlert,
    Calendar, RotateCcw, PackageX, CheckCircle,
} from 'lucide-react';
import { useToast } from '../Toast/Toast';
import EmptyState from '../ui/EmptyState';
import { ActionsDropdown } from '../ui/DataTable';
import api from '../../api';
import axios from 'axios';
import { getTabAuthItem } from '../Auth/authRedirect';
import './TaskComments.css';

interface CommentAttachmentDTO {
    id: string;
    fileName: string;
    fileSize?: number;
    fileType?: string;
}

interface CommentDTO {
    taskCommentId: string;
    taskId: string;
    employeeId: string;
    accountId?: string;
    authorName: string;
    message: string;
    attachmentFileName?: string;
    attachments?: CommentAttachmentDTO[];
    createdAt: string;
    updatedAt?: string;
}

interface TaskCommentsProps {
    taskId: string;
    currentEmployeeId: string;
    taskReferenceNumber?: string;
}

const fmtDateTime = (d: string): string => {
    if (!d) return '';
    const date = new Date(d);
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) +
        ' · ' + date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
};

const getCurrentAccountId = (): string => {
    const token = getTabAuthItem('authToken');
    if (!token) return '';
    try {
        const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '')));
        return payload[
            'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier'
        ] ?? payload.sub ?? payload.nameid ?? '';
    } catch { return ''; }
};

export interface ParsedFailureComment {
    isFollowUpRemark: boolean;
    isUpdate: boolean;
    failureType: string;
    attemptCount: number;
    reason: string;
    driver: string;
    recorded: string;
    rawText: string;
}

export interface ParsedCancellationComment {
    isCancellationRemark: boolean;
    waybillNo: string;
    reason: string;
    cancelledBy: string;
    recorded: string;
    rawText: string;
}

export function parseCancellationComment(content: string): ParsedCancellationComment | null {
    if (!content) return null;
    if (!content.startsWith('[Order Cancelled in DMS]')) return null;

    const waybillMatch = content.match(/Waybill:\s*([^|]+)/i);
    const reasonMatch = content.match(/Reason:\s*([^|]+)/i);
    const cancelledByMatch = content.match(/Cancelled By:\s*([^|]+)/i);
    const recordedMatch = content.match(/Recorded:\s*(.+)$/i);

    return {
        isCancellationRemark: true,
        waybillNo: waybillMatch ? waybillMatch[1].trim() : '',
        reason: reasonMatch ? reasonMatch[1].trim() : 'Operational Cancellation',
        cancelledBy: cancelledByMatch ? cancelledByMatch[1].trim() : 'DMS System',
        recorded: recordedMatch ? recordedMatch[1].trim() : '',
        rawText: content,
    };
}

export function parseFailureFollowUpComment(content: string): ParsedFailureComment | null {
    if (!content) return null;
    const isLogged = content.startsWith('[Failure Follow-up Logged]');
    const isUpdate = content.startsWith('[Failure Follow-up Update]');
    if (!isLogged && !isUpdate) return null;

    const typeMatch = content.match(/Type:\s*([^|]+)/i);
    const attemptMatch = content.match(/Attempt\s*#?(\d+)/i);
    const reasonMatch = content.match(/Reason:\s*([^|]+)/i);
    const driverMatch = content.match(/Driver:\s*([^|]+)/i);
    const recordedMatch = content.match(/Recorded:\s*(.+)$/i);

    return {
        isFollowUpRemark: true,
        isUpdate,
        failureType: typeMatch ? typeMatch[1].trim() : 'Operational Exception',
        attemptCount: attemptMatch ? parseInt(attemptMatch[1], 10) : 1,
        reason: reasonMatch ? reasonMatch[1].trim() : 'Unspecified Exception',
        driver: driverMatch ? driverMatch[1].trim() : 'N/A',
        recorded: recordedMatch ? recordedMatch[1].trim() : '',
        rawText: content,
    };
}

export interface ParsedRecipientRequestComment {
    isRecipientRequest: boolean;
    requestedDate: string;
    contact?: string;
    remarks?: string;
    rawText: string;
}

export function parseRecipientRedeliveryRequestComment(content: string): ParsedRecipientRequestComment | null {
    if (!content) return null;
    if (!content.includes('[Recipient Redelivery Request Received]')) return null;

    const dateMatch = content.match(/Requested Date:\s*([0-9]{4}-[0-9]{2}-[0-9]{2})/i);
    const contactMatch = content.match(/Contact:\s*([^.]+?)(?:\.|$)/i);
    const remarksMatch = content.match(/Remarks:\s*(.+)$/i);

    return {
        isRecipientRequest: true,
        requestedDate: dateMatch ? dateMatch[1].trim() : '',
        contact: contactMatch ? contactMatch[1].trim() : undefined,
        remarks: remarksMatch ? remarksMatch[1].trim() : undefined,
        rawText: content,
    };
}

export interface ParsedReturnToSenderComment {
    isReturnToSender: boolean;
    attemptCount: number;
    reason?: string;
    message: string;
    rawText: string;
}

export function parseReturnToSenderComment(content: string): ParsedReturnToSenderComment | null {
    if (!content) return null;
    if (!content.includes('[Return to Sender]')) return null;

    const attemptMatch = content.match(/Attempt\s*#?(\d+)/i);
    const reasonMatch = content.match(/Reason:\s*([^.]+?)(?:\.|$)/i);

    return {
        isReturnToSender: true,
        attemptCount: attemptMatch ? parseInt(attemptMatch[1], 10) : 3,
        reason: reasonMatch ? reasonMatch[1].trim() : undefined,
        message: content.replace(/^\[Return to Sender\]\s*/i, '').trim(),
        rawText: content,
    };
}

export interface ParsedCoordinatorDecisionComment {
    isCoordinatorDecision: boolean;
    decision: string;
    approver: string;
    scheduledDate?: string;
    remarks?: string;
    rawText: string;
}

export function parseCoordinatorDecisionComment(content: string): ParsedCoordinatorDecisionComment | null {
    if (!content) return null;
    const match = content.match(/\[Coordinator Decision:\s*([^\]]+)\]/i);
    if (!match) return null;

    const decision = match[1].trim();
    const approverMatch = content.match(/Recorded by\s*([^.]+?)(?:\.|$)/i);
    const dateMatch = content.match(/Scheduled Date:\s*([0-9]{4}-[0-9]{2}-[0-9]{2})/i);
    const remarksMatch = content.match(/Remarks:\s*(.+)$/i);

    return {
        isCoordinatorDecision: true,
        decision,
        approver: approverMatch ? approverMatch[1].trim() : 'Coordinator',
        scheduledDate: dateMatch ? dateMatch[1].trim() : undefined,
        remarks: remarksMatch ? remarksMatch[1].trim() : undefined,
        rawText: content,
    };
}

export interface ParsedFomsEndorsementSyncComment {
    isFomsSyncRemark: boolean;
    invoiceNumber: string;
    messageText: string;
    rawText: string;
}

export function parseFomsEndorsementSyncComment(content: string): ParsedFomsEndorsementSyncComment | null {
    if (!content) return null;
    if (!content.includes('[FOMS Endorsement Sync]')) return null;

    const invoiceMatch = content.match(/invoice\s+([A-Za-z0-9-]+)/i);
    return {
        isFomsSyncRemark: true,
        invoiceNumber: invoiceMatch ? invoiceMatch[1].trim() : '',
        messageText: content,
        rawText: content,
    };
}

export interface ParsedFomsPaymentNotificationComment {
    isFomsPaymentRemark: boolean;
    invoiceNumber: string;
    messageText: string;
    rawText: string;
}

export function parseFomsPaymentNotificationComment(content: string): ParsedFomsPaymentNotificationComment | null {
    if (!content) return null;
    if (!content.includes('[FOMS Payment Notification]')) return null;

    const invoiceMatch = content.match(/invoice\s+([A-Za-z0-9-]+)/i);
    return {
        isFomsPaymentRemark: true,
        invoiceNumber: invoiceMatch ? invoiceMatch[1].trim() : '',
        messageText: content,
        rawText: content,
    };
}

export interface ParsedFomsOverdueAlertComment {
    isFomsOverdueRemark: boolean;
    invoiceNumber: string;
    daysOverdue: number;
    amountDue: string;
    messageText: string;
    rawText: string;
}

export function parseFomsOverdueAlertComment(content: string): ParsedFomsOverdueAlertComment | null {
    if (!content) return null;
    if (!content.includes('[FOMS Overdue Alert]')) return null;

    const invoiceMatch = content.match(/invoice\s+([A-Za-z0-9-]+)/i);
    const daysMatch = content.match(/(\d+)\s+days overdue/i);
    const amountMatch = content.match(/₱\s*([\d,]+(?:\.\d+)?)/);

    return {
        isFomsOverdueRemark: true,
        invoiceNumber: invoiceMatch ? invoiceMatch[1].trim() : '',
        daysOverdue: daysMatch ? parseInt(daysMatch[1], 10) : 0,
        amountDue: amountMatch ? amountMatch[1].trim() : '',
        messageText: content,
        rawText: content,
    };
}

export interface ParsedFomsCollectionOutcomeComment {
    isFomsCollectionOutcomeRemark: boolean;
    outcome: string;
    actionTaken: string;
    messageText: string;
    rawText: string;
}

export function parseFomsCollectionOutcomeComment(content: string): ParsedFomsCollectionOutcomeComment | null {
    if (!content) return null;
    if (!content.includes('[Collection Outcome]')) return null;

    const outcomeMatch = content.match(/outcome:\s*([^.]+)/i);
    const actionMatch = content.match(/Action:\s*([^.]+)/i);

    return {
        isFomsCollectionOutcomeRemark: true,
        outcome: outcomeMatch ? outcomeMatch[1].trim() : '',
        actionTaken: actionMatch ? actionMatch[1].trim() : '',
        messageText: content,
        rawText: content,
    };
}

const TaskComments: React.FC<TaskCommentsProps> = ({
    taskId,
    currentEmployeeId: _propId,
    taskReferenceNumber,
}) => {
    const currentUserId = getCurrentAccountId();
    const currentEmployeeId = currentUserId || _propId;
    const [comments, setComments] = useState<CommentDTO[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [newMessage, setNewMessage] = useState('');
    const [attachments, setAttachments] = useState<File[]>([]);
    const [sending, setSending] = useState(false);
    const { success } = useToast();
    const [editingId, setEditingId] = useState<string | null>(null);
    const [editMessage, setEditMessage] = useState('');
    const [savingEdit, setSavingEdit] = useState(false);
    const threadRef = useRef<HTMLDivElement>(null);

    const fetchComments = useCallback(async () => {
        setLoading(true);
        setError('');
        try {
            const res = await api.get<any>(`/api/tasks/${taskId}/comments`);
            const json = res.data;
            const list: any[] = json.isSuccess && Array.isArray(json.data?.items) ? json.data.items : (json.isSuccess && Array.isArray(json.data) ? json.data : []);
            setComments(list.map((c: any) => ({
                taskCommentId: c.id ?? c.taskCommentId,
                taskId: c.taskId ?? taskId,
                employeeId: c.authorId ?? c.employeeId ?? '',
                accountId: c.authorId ?? c.accountId ?? '',
                authorName: c.authorName ?? '',
                message: c.content ?? c.message ?? '',
                attachmentFileName: c.attachmentFileName ?? '',
                attachments: Array.isArray(c.attachments)
                    ? c.attachments.map((a: any) => ({
                        // Zero-GUID marks a legacy single-file comment with no
                        // attachment record; route its download via the legacy endpoint.
                        id: (a.id && a.id !== '00000000-0000-0000-0000-000000000000') ? a.id : '',
                        fileName: a.fileName ?? '',
                        fileSize: a.fileSize,
                        fileType: a.fileType,
                    }))
                    : (c.attachmentFileName ? [{ id: '', fileName: c.attachmentFileName }] : []),
                createdAt: c.createdAt ?? '',
                updatedAt: c.updatedAt ?? undefined,
            })));
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to load comments.');
            setComments([]);
        } finally {
            setLoading(false);
        }
    }, [taskId]);

    useEffect(() => { fetchComments(); }, [fetchComments]);

    useEffect(() => {
        const el = threadRef.current;
        if (!el) return;
        el.scrollTop = el.scrollHeight;
    }, [comments]);

    const handleAttachmentChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(e.target.files ?? []);
        if (e.target.value) e.target.value = '';
        if (files.length === 0) return;
        for (const file of files) {
            if (file.size > 20 * 1024 * 1024) { setError('Attachment exceeds maximum size of 20MB.'); return; }
            const ext = file.name.split('.').pop()?.toLowerCase();
            if (!['pdf', 'docx', 'xlsx', 'jpg', 'png', 'jpeg'].includes(ext ?? '')) {
                setError('Allowed file types: PDF, DOCX, XLSX, JPG, PNG.');
                return;
            }
        }
        setAttachments(files);
        setError('');
    };

    const handleDownloadAttachment = async (commentId: string, attachmentId: string, fileName: string) => {
        const token = getTabAuthItem('authToken');
        try {
            // Multi-file comments use the per-attachment endpoint; legacy
            // single-file comments (no attachment id) use the comment-level endpoint.
            const url = attachmentId
                ? `/api/tasks/${taskId}/comments/${commentId}/attachments/${attachmentId}/download`
                : `/api/tasks/${taskId}/comments/${commentId}/attachment/download`;
            const res = await axios.get(url, {
                responseType: 'blob',
                headers: { Authorization: `Bearer ${token}` },
            });
            const blob = res.data;
            const objectUrl = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = objectUrl;
            a.download = fileName;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(objectUrl);
        } catch {
            setError('Unable to download attachment. The file may no longer be available.');
        }
    };

    const handleSend = async () => {
        // A comment can be sent with only an attachment (no typed message).
        if (!newMessage.trim() && attachments.length === 0) { setError('Comment content is required.'); return; }
        setError('');
        setSending(true);
        try {
            const fd = new FormData();
            fd.append('content', newMessage.trim());
            attachments.forEach(file => fd.append('attachments', file));
            await api.upload(`/api/tasks/${taskId}/comments`, fd);
            setNewMessage('');
            setAttachments([]);
            success('Comment added successfully.');
            await fetchComments();
        } catch (err: any) {
            setError(err.response?.data?.message || err.response?.data?.Message || err.message || 'Failed to send comment.');
        } finally {
            setSending(false);
        }
    };

    const handleKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSend(); }
    };

    const startEdit = (c: CommentDTO) => {
        setEditingId(c.taskCommentId);
        setEditMessage(c.message);
        setError('');
    };

    const cancelEdit = () => {
        setEditingId(null);
        setEditMessage('');
        setError('');
    };

    const saveEdit = async () => {
        if (!editMessage.trim()) { setError('Comment content is required.'); return; }
        setError('');
        setSavingEdit(true);
        try {
            await api.put(`/api/tasks/${taskId}/comments/${editingId}`, { content: editMessage.trim() });
            cancelEdit();
            success('Comment updated successfully.');
            await fetchComments();
        } catch (err: any) {
            setError(err.message);
        } finally {
            setSavingEdit(false);
        }
    };

    const deleteComment = async (commentId: string) => {
        if (!window.confirm('Are you sure you want to delete this comment?')) return;
        try {
            await api.delete(`/api/tasks/${taskId}/comments/${commentId}`);
            success('Comment deleted successfully.');
            await fetchComments();
        } catch (err: any) {
            setError(err.message);
        }
    };

    const isOwnComment = (c: CommentDTO) =>
        c.accountId === currentUserId || c.accountId?.toUpperCase() === currentUserId.toUpperCase();

    return (
        <div className="tc-container">
            <div className="tc-header">
                <span className="tc-title">Comments</span>
                <span className="tc-count">{comments.length}</span>
            </div>

            {error && (
                <div className="tc-error"><AlertCircle size={14} /> {error}</div>
            )}

            <div className="tc-thread" ref={threadRef}>
                {loading ? (
                    <div className="tc-loading"><Loader2 size={18} className="tc-spin" /> Loading comments...</div>
                ) : comments.length === 0 ? (
                    <EmptyState icon={<FileText size={22} strokeWidth={1.5} />} title="No comments yet." description="Start the conversation below." />
                ) : comments.map(c => {
                    const failureRemark = parseFailureFollowUpComment(c.message);
                    if (failureRemark) {
                        return (
                            <div
                                key={c.taskCommentId}
                                className={`tc-msg tc-msg-theirs tc-msg-automated ${failureRemark.attemptCount > 1 ? 'tc-msg-critical' : 'tc-msg-warning'}`}
                                data-testid="tc-failure-remark"
                            >
                                <div className={`tc-avatar tc-avatar-dms ${failureRemark.attemptCount > 1 ? 'critical' : 'warning'}`} title="DMS Automated Integration">
                                    <Truck size={14} />
                                </div>
                                <div className="tc-body">
                                    <div className="tc-automated-header">
                                        <span className="tc-author tc-author-dms">DMS System Integration</span>
                                        <span className={`tc-dms-tag ${failureRemark.attemptCount > 1 ? 'critical' : 'warning'}`}>
                                            {failureRemark.isUpdate ? 'Follow-up Update' : 'Follow-up Logged'}
                                        </span>
                                        <span className={`tc-attempt-badge ${failureRemark.attemptCount > 1 ? 'critical' : 'warning'}`}>
                                            Attempt #{failureRemark.attemptCount}
                                        </span>
                                    </div>

                                    <div className={`tc-dms-card ${failureRemark.attemptCount > 1 ? 'critical' : 'warning'}`}>
                                        <div className="tc-dms-card-top">
                                            <div className="tc-dms-type-badge">
                                                <AlertTriangle size={12} />
                                                <span>{failureRemark.failureType}</span>
                                            </div>
                                            {failureRemark.recorded && (
                                                <span className="tc-dms-recorded-time">{failureRemark.recorded}</span>
                                            )}
                                        </div>

                                        <div className="tc-dms-reason-box">
                                            <span className="tc-dms-reason-label">Failure Reason:</span>
                                            <span className="tc-dms-reason-text">{failureRemark.reason}</span>
                                        </div>

                                        <div className="tc-dms-footer-meta">
                                            <span className="tc-dms-driver">
                                                <strong>Driver:</strong> {failureRemark.driver}
                                            </span>
                                        </div>

                                        <div className="tc-dms-raw-toggle">
                                            <span className="tc-dms-raw-text">{c.message}</span>
                                        </div>
                                    </div>

                                    <div className="tc-meta">
                                        <span className="tc-time">{fmtDateTime(c.createdAt)}</span>
                                        <span className="tc-dms-system-note">Automated Closed-Loop Audit Entry</span>
                                    </div>
                                </div>
                            </div>
                        );
                    }

                    const cancellationRemark = parseCancellationComment(c.message);
                    if (cancellationRemark) {
                        return (
                            <div
                                key={c.taskCommentId}
                                className="tc-msg tc-msg-theirs tc-msg-automated tc-msg-cancelled"
                                data-testid="tc-cancellation-remark"
                            >
                                <div className="tc-avatar tc-avatar-dms cancelled" title="DMS Order Cancellation">
                                    <Truck size={14} />
                                </div>
                                <div className="tc-body">
                                    <div className="tc-automated-header">
                                        <span className="tc-author tc-author-dms cancelled">DMS System Integration</span>
                                        <span className="tc-dms-tag cancelled">
                                            Order Cancelled
                                        </span>
                                        {cancellationRemark.waybillNo && (
                                            <span className="tc-waybill-badge cancelled">
                                                WB: {cancellationRemark.waybillNo}
                                            </span>
                                        )}
                                    </div>

                                    <div className="tc-dms-card cancelled">
                                        <div className="tc-dms-card-top">
                                            <div className="tc-dms-type-badge cancelled">
                                                <AlertCircle size={12} />
                                                <span>Delivery Order Cancelled in DMS</span>
                                            </div>
                                            {cancellationRemark.recorded && (
                                                <span className="tc-dms-recorded-time">{cancellationRemark.recorded}</span>
                                            )}
                                        </div>

                                        <div className="tc-dms-reason-box cancelled">
                                            <span className="tc-dms-reason-label">Cancellation Reason:</span>
                                            <span className="tc-dms-reason-text">{cancellationRemark.reason}</span>
                                        </div>

                                        <div className="tc-dms-footer-meta">
                                            <span className="tc-dms-cancelled-by">
                                                <strong>Cancelled By:</strong> {cancellationRemark.cancelledBy}
                                            </span>
                                        </div>

                                        <div className="tc-dms-raw-toggle">
                                            <span className="tc-dms-raw-text">{c.message}</span>
                                        </div>
                                    </div>

                                    <div className="tc-meta">
                                        <span className="tc-time">{fmtDateTime(c.createdAt)}</span>
                                        <span className="tc-dms-system-note">Automated Closed-Loop Cancellation Entry</span>
                                    </div>
                                </div>
                            </div>
                        );
                    }

                    const recipientRequestRemark = parseRecipientRedeliveryRequestComment(c.message);
                    if (recipientRequestRemark) {
                        return (
                            <div
                                key={c.taskCommentId}
                                className="tc-msg tc-msg-theirs tc-msg-automated tc-msg-recipient-request"
                                data-testid="tc-recipient-request-remark"
                            >
                                <div className="tc-avatar tc-avatar-dms recipient-request" title="Recipient Redelivery Request">
                                    <Calendar size={14} color="#0284c7" />
                                </div>
                                <div className="tc-body">
                                    <div className="tc-automated-header">
                                        <span className="tc-author tc-author-dms recipient-request">Recipient Action</span>
                                        <span className="tc-dms-tag recipient-request">
                                            Recipient Redelivery Request Received
                                        </span>
                                        {recipientRequestRemark.requestedDate && (
                                            <span className="tc-date-badge recipient-request">
                                                Requested: {recipientRequestRemark.requestedDate}
                                            </span>
                                        )}
                                    </div>

                                    <div className="tc-dms-card recipient-request">
                                        <div className="tc-dms-card-top">
                                            <div className="tc-dms-type-badge recipient-request">
                                                <Calendar size={12} color="#0284c7" />
                                                <span>Redelivery Rescheduling Request</span>
                                            </div>
                                            {recipientRequestRemark.requestedDate && (
                                                <span className="tc-dms-recorded-time">
                                                    Target Date: {recipientRequestRemark.requestedDate}
                                                </span>
                                            )}
                                        </div>

                                        {recipientRequestRemark.remarks && (
                                            <div className="tc-dms-reason-box recipient-request">
                                                <span className="tc-dms-reason-label">Recipient Remarks:</span>
                                                <span className="tc-dms-reason-text">{recipientRequestRemark.remarks}</span>
                                            </div>
                                        )}

                                        {recipientRequestRemark.contact && (
                                            <div className="tc-dms-footer-meta">
                                                <span className="tc-dms-driver">
                                                    <strong>Contact:</strong> {recipientRequestRemark.contact}
                                                </span>
                                            </div>
                                        )}

                                        <div className="tc-dms-raw-toggle">
                                            <span className="tc-dms-raw-text">{c.message}</span>
                                        </div>
                                    </div>

                                    <div className="tc-meta">
                                        <span className="tc-time">{fmtDateTime(c.createdAt)}</span>
                                        <span className="tc-dms-system-note">Recipient Inbound Redelivery Request</span>
                                    </div>
                                </div>
                            </div>
                        );
                    }

                    const rtsRemark = parseReturnToSenderComment(c.message);
                    if (rtsRemark) {
                        return (
                            <div
                                key={c.taskCommentId}
                                className="tc-msg tc-msg-theirs tc-msg-automated tc-msg-critical"
                                data-testid="tc-return-to-sender-remark"
                            >
                                <div className="tc-avatar tc-avatar-dms critical" title="Return to Sender">
                                    <PackageX size={14} color="#dc2626" />
                                </div>
                                <div className="tc-body">
                                    <div className="tc-automated-header">
                                        <span className="tc-author tc-author-dms critical">DMS Operational Policy</span>
                                        <span className="tc-dms-tag critical">
                                            Return to Sender
                                        </span>
                                        <span className="tc-attempt-badge critical">
                                            Attempt #{rtsRemark.attemptCount}
                                        </span>
                                    </div>

                                    <div className="tc-dms-card critical">
                                        <div className="tc-dms-card-top">
                                            <div className="tc-dms-type-badge critical">
                                                <AlertTriangle size={12} color="#dc2626" />
                                                <span>Terminal Exception: Redelivery Prohibited</span>
                                            </div>
                                        </div>

                                        <div className="tc-dms-reason-box critical">
                                            <span className="tc-dms-reason-label">Policy Enforcement:</span>
                                            <span className="tc-dms-reason-text">
                                                {c.message}
                                            </span>
                                        </div>

                                        {rtsRemark.reason && (
                                            <div className="tc-dms-footer-meta">
                                                <span className="tc-dms-driver">
                                                    <strong>Failure Reason:</strong> {rtsRemark.reason}
                                                </span>
                                            </div>
                                        )}

                                        <div className="tc-dms-raw-toggle">
                                            <span className="tc-dms-raw-text">{c.message}</span>
                                        </div>
                                    </div>

                                    <div className="tc-meta">
                                        <span className="tc-time">{fmtDateTime(c.createdAt)}</span>
                                        <span className="tc-dms-system-note">Automatic Terminal RTS Dispatched to DMS</span>
                                    </div>
                                </div>
                            </div>
                        );
                    }

                    const coordDecisionRemark = parseCoordinatorDecisionComment(c.message);
                    if (coordDecisionRemark) {
                        const isApproved = coordDecisionRemark.decision.toLowerCase() === 'approved';
                        const isRts = coordDecisionRemark.decision.toLowerCase() === 'return to sender';
                        const badgeClass = isApproved ? 'success' : isRts ? 'warning' : 'critical';

                        return (
                            <div
                                key={c.taskCommentId}
                                className={`tc-msg tc-msg-theirs tc-msg-automated tc-msg-coord-decision tc-msg-${badgeClass}`}
                                data-testid="tc-coordinator-decision-remark"
                            >
                                <div className={`tc-avatar tc-avatar-dms ${badgeClass}`} title="Coordinator Redelivery Decision">
                                    {isApproved ? <CheckCircle2 size={14} color="#059669" /> : isRts ? <RotateCcw size={14} color="#d97706" /> : <X size={14} color="#dc2626" />}
                                </div>
                                <div className="tc-body">
                                    <div className="tc-automated-header">
                                        <span className={`tc-author tc-author-dms ${badgeClass}`}>Coordinator Decision</span>
                                        <span className={`tc-dms-tag ${badgeClass}`}>
                                            Decision: {coordDecisionRemark.decision}
                                        </span>
                                        {coordDecisionRemark.scheduledDate && (
                                            <span className="tc-date-badge success">
                                                Scheduled: {coordDecisionRemark.scheduledDate}
                                            </span>
                                        )}
                                    </div>

                                    <div className={`tc-dms-card ${badgeClass}`}>
                                        <div className="tc-dms-card-top">
                                            <div className={`tc-dms-type-badge ${badgeClass}`}>
                                                <FileCheck size={12} />
                                                <span>Coordinator Review Recorded: {coordDecisionRemark.decision}</span>
                                            </div>
                                            {coordDecisionRemark.scheduledDate && (
                                                <span className="tc-dms-recorded-time">
                                                    Date: {coordDecisionRemark.scheduledDate}
                                                </span>
                                            )}
                                        </div>

                                        {coordDecisionRemark.remarks && (
                                            <div className={`tc-dms-reason-box ${badgeClass}`}>
                                                <span className="tc-dms-reason-label">Coordinator Remarks:</span>
                                                <span className="tc-dms-reason-text">{coordDecisionRemark.remarks}</span>
                                            </div>
                                        )}

                                        <div className="tc-dms-footer-meta">
                                            <span className="tc-dms-driver">
                                                <strong>Approver:</strong> {coordDecisionRemark.approver}
                                            </span>
                                        </div>

                                        <div className="tc-dms-raw-toggle">
                                            <span className="tc-dms-raw-text">{c.message}</span>
                                        </div>
                                    </div>

                                    <div className="tc-meta">
                                        <span className="tc-time">{fmtDateTime(c.createdAt)}</span>
                                        <span className="tc-dms-system-note">Recorded &amp; Dispatched to DMS M2M</span>
                                    </div>
                                </div>
                            </div>
                        );
                    }

                    const fomsPaymentRemark = parseFomsPaymentNotificationComment(c.message);
                    if (fomsPaymentRemark) {
                        return (
                            <div
                                key={c.taskCommentId}
                                className="tc-msg tc-msg-theirs tc-msg-automated tc-msg-foms-payment"
                                data-testid="tc-foms-payment-remark"
                            >
                                <div className="tc-avatar tc-avatar-foms-payment" title="FOMS Payment Notification">
                                    <CheckCircle2 size={14} color="#059669" />
                                </div>
                                <div className="tc-body">
                                    <div className="tc-automated-header">
                                        <span className="tc-author tc-author-foms-payment">FOMS System Integration</span>
                                        <span className="tc-foms-tag tc-foms-tag-payment">
                                            Payment Settlement Concluded
                                        </span>
                                        {fomsPaymentRemark.invoiceNumber && (
                                            <span className="tc-invoice-badge tc-invoice-badge-payment">
                                                INV: {fomsPaymentRemark.invoiceNumber}
                                            </span>
                                        )}
                                    </div>

                                    <div className="tc-foms-card foms-payment-card settlement-card">
                                        <div className="tc-foms-card-top">
                                            <div className="tc-foms-type-badge type-settled">
                                                <CheckCircle2 size={12} color="#059669" />
                                                <span>Full Payment Settled</span>
                                            </div>
                                        </div>

                                        <div className="tc-foms-reason-box settlement-box">
                                            <span className="tc-foms-reason-text">{c.message}</span>
                                        </div>

                                        <div className="tc-foms-footer-meta">
                                            <span className="tc-foms-note">
                                                Outstanding balance cleared in full • Collection follow-up concluded (Workflow Step 6)
                                            </span>
                                        </div>
                                    </div>

                                    <div className="tc-meta">
                                        <span className="tc-time">{fmtDateTime(c.createdAt)}</span>
                                        <span className="tc-dms-system-note">Automated M2M Settlement &amp; Conclusion Remark</span>
                                    </div>
                                </div>
                            </div>
                        );
                    }

                    const fomsSyncRemark = parseFomsEndorsementSyncComment(c.message);
                    if (fomsSyncRemark) {
                        return (
                            <div
                                key={c.taskCommentId}
                                className="tc-msg tc-msg-theirs tc-msg-automated tc-msg-foms-sync"
                                data-testid="tc-foms-duplicate-remark"
                            >
                                <div className="tc-avatar tc-avatar-foms" title="FOMS Endorsement Sync">
                                    <FileCheck size={14} />
                                </div>
                                <div className="tc-body">
                                    <div className="tc-automated-header">
                                        <span className="tc-author tc-author-foms">FOMS System Integration</span>
                                        <span className="tc-foms-tag">
                                            Duplicate Endorsement Sync
                                        </span>
                                        {fomsSyncRemark.invoiceNumber && (
                                            <span className="tc-invoice-badge">
                                                INV: {fomsSyncRemark.invoiceNumber}
                                            </span>
                                        )}
                                    </div>

                                    <div className="tc-foms-card duplicate">
                                        <div className="tc-foms-card-top">
                                            <div className="tc-foms-type-badge">
                                                <CheckCircle2 size={12} color="#059669" />
                                                <span>Duplicate Endorsement Request Verified</span>
                                            </div>
                                        </div>

                                        <div className="tc-foms-reason-box">
                                            <span className="tc-foms-reason-text">{c.message}</span>
                                        </div>

                                        <div className="tc-foms-footer-meta">
                                            <span className="tc-foms-note">
                                                Open task record preserved without duplicate creation (FR-044)
                                            </span>
                                        </div>
                                    </div>

                                    <div className="tc-meta">
                                        <span className="tc-time">{fmtDateTime(c.createdAt)}</span>
                                        <span className="tc-dms-system-note">Automated M2M Idempotency Audit Remark</span>
                                    </div>
                                </div>
                            </div>
                        );
                    }

                    const fomsOverdueRemark = parseFomsOverdueAlertComment(c.message);
                    if (fomsOverdueRemark) {
                        return (
                            <div
                                key={c.taskCommentId}
                                className="tc-msg tc-msg-theirs tc-msg-automated tc-msg-foms-overdue"
                                data-testid="tc-foms-overdue-duplicate-remark"
                            >
                                <div className="tc-avatar tc-avatar-foms-overdue" title="FOMS Overdue Alert">
                                    <ShieldAlert size={14} color="#dc2626" />
                                </div>
                                <div className="tc-body">
                                    <div className="tc-automated-header">
                                        <span className="tc-author tc-author-foms-overdue">FOMS System Integration</span>
                                        <span className="tc-foms-tag tc-foms-tag-overdue">
                                            Duplicate Overdue Alert
                                        </span>
                                        {fomsOverdueRemark.invoiceNumber && (
                                            <span className="tc-invoice-badge tc-invoice-badge-overdue">
                                                INV: {fomsOverdueRemark.invoiceNumber}
                                            </span>
                                        )}
                                    </div>

                                    <div className="tc-foms-card duplicate foms-overdue-card">
                                        <div className="tc-foms-card-top">
                                            <div className="tc-foms-type-badge type-overdue">
                                                <AlertCircle size={12} color="#dc2626" />
                                                <span>Duplicate Overdue Alert Intercepted</span>
                                            </div>
                                        </div>

                                        <div className="tc-foms-reason-box overdue-box">
                                            <span className="tc-foms-reason-text">{c.message}</span>
                                        </div>

                                        <div className="tc-foms-footer-meta">
                                            <span className="tc-foms-note">
                                                Existing open task retained per single-active task idempotency (FR-044)
                                            </span>
                                        </div>
                                    </div>

                                    <div className="tc-meta">
                                        <span className="tc-time">{fmtDateTime(c.createdAt)}</span>
                                        <span className="tc-dms-system-note">Automated M2M Overdue Alert Audit Remark</span>
                                    </div>
                                </div>
                            </div>
                        );
                    }

                    const fomsCollectionOutcomeRemark = parseFomsCollectionOutcomeComment(c.message);
                    if (fomsCollectionOutcomeRemark) {
                        return (
                            <div
                                key={c.taskCommentId}
                                className="tc-msg tc-msg-theirs tc-msg-automated tc-msg-foms-outcome"
                                data-testid="tc-foms-collection-outcome-remark"
                            >
                                <div className="tc-avatar tc-avatar-foms-outcome" title="FOMS Collection Outcome">
                                    <CheckCircle2 size={14} color="#059669" />
                                </div>
                                <div className="tc-body">
                                    <div className="tc-automated-header">
                                        <span className="tc-author tc-author-foms-outcome">STARS Coordinator</span>
                                        <span className="tc-foms-tag tc-foms-tag-outcome">
                                            Collection Follow-up Outcome
                                        </span>
                                    </div>

                                    <div className="tc-foms-card outcome-card">
                                        <div className="tc-foms-card-top">
                                            <div className="tc-foms-type-badge type-outcome">
                                                <CheckCircle2 size={12} color="#059669" />
                                                <span>Follow-up Outcome: {fomsCollectionOutcomeRemark.outcome}</span>
                                            </div>
                                        </div>

                                        <div className="tc-foms-reason-box outcome-box">
                                            <span className="tc-foms-reason-text">{c.message}</span>
                                        </div>

                                        <div className="tc-foms-footer-meta">
                                            <span className="tc-foms-note">
                                                Collection outcome returned to FOMS callback (FOMS FR-033)
                                            </span>
                                        </div>
                                    </div>

                                    <div className="tc-meta">
                                        <span className="tc-time">{fmtDateTime(c.createdAt)}</span>
                                        <span className="tc-dms-system-note">Coordinator Collection Action Remark</span>
                                    </div>
                                </div>
                            </div>
                        );
                    }

                    const isMe = isOwnComment(c);
                    const isEditing = editingId === c.taskCommentId;
                    return (
                        <div key={c.taskCommentId} className={`tc-msg${isMe ? ' tc-msg-mine' : ' tc-msg-theirs'}`}>
                            {!isMe && <div className="tc-avatar">{c.authorName.charAt(0).toUpperCase()}</div>}
                            <div className="tc-body">
                                {!isMe && <span className="tc-author">{c.authorName}</span>}
                                {isEditing ? (
                                    <div className="tc-edit-box">
                                        <textarea
                                            className="tc-edit-textarea"
                                            value={editMessage}
                                            maxLength={1000}
                                            onChange={e => setEditMessage(e.target.value)}
                                            autoFocus
                                        />
                                        <div className="tc-edit-actions">
                                            <span className="tc-char-count">{editMessage.length}/1000</span>
                                            <div style={{ display: 'flex', gap: 6 }}>
                                                <button className="tc-btn tc-btn-sm" onClick={cancelEdit} disabled={savingEdit}>
                                                    Cancel
                                                </button>
                                                <button className="tc-btn tc-btn-primary tc-btn-sm" onClick={saveEdit} disabled={savingEdit || !editMessage.trim()}>
                                                    {savingEdit ? <><Loader2 size={12} className="tc-spin" /> Saving...</> : 'Save'}
                                                </button>
                                            </div>
                                        </div>
                                    </div>
                                ) : (
                                    <>
                                        <div className={`tc-bubble${isMe ? ' tc-bubble-mine' : ' tc-bubble-theirs'}`}>
                                            {c.message}
                                        </div>
                                        {(c.attachments && c.attachments.length > 0) && (
                                            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, marginTop: 6 }}>
                                                {c.attachments.map(a => (
                                                    <button
                                                        key={a.id || a.fileName}
                                                        className="tc-attachment-link"
                                                        onClick={() => handleDownloadAttachment(c.taskCommentId, a.id, a.fileName)}
                                                        title="Download attachment"
                                                    >
                                                        <Paperclip size={12} /> {a.fileName}
                                                    </button>
                                                ))}
                                            </div>
                                        )}
                                        <div className="tc-meta">
                                            <span className="tc-time">{fmtDateTime(c.createdAt)}</span>
                                            {c.updatedAt && <span className="tc-edited">(edited)</span>}
                                            {isMe && (
                                                <div className="tc-actions">
                                                    <ActionsDropdown
                                                        triggerTitle="Comment actions"
                                                        actions={[
                                                            { label: 'Edit Comment', icon: <Pencil size={13} />, onClick: () => startEdit(c) },
                                                            { label: 'Delete Comment', icon: <Trash2 size={13} />, onClick: () => deleteComment(c.taskCommentId), variant: 'danger' }
                                                        ]}
                                                    />
                                                </div>
                                            )}
                                        </div>
                                    </>
                                )}
                            </div>
                            {isMe && !isEditing && (
                                <div className="tc-avatar tc-avatar-self">{c.authorName.charAt(0).toUpperCase()}</div>
                            )}
                        </div>
                    );
                })}
            </div>

            <div className="tc-input-area">
                {taskReferenceNumber && (
                    <div className="tc-task-ref" style={{ padding: '8px 12px', marginBottom: 8, background: '#f8f9fa', borderRadius: 8, border: '1px solid #e2e8f0', fontSize: 12, color: '#64748b', display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span style={{ fontWeight: 600 }}>Task ID:</span>
                        <span style={{ fontFamily: 'monospace', color: '#1e293b' }}>{taskReferenceNumber}</span>
                    </div>
                )}
                <div className="tc-input-row">
                    <div className="tc-self-avatar">
                        {getTabAuthItem('employeeName')?.charAt(0)?.toUpperCase() ?? 'U'}
                    </div>
                    <div className="tc-input-box">
                        <textarea
                            className="tc-textarea"
                            placeholder="Write a comment… (Enter to send)"
                            value={newMessage}
                            maxLength={1000}
                            onChange={e => { setNewMessage(e.target.value); setError(''); }}
                            onKeyDown={handleKeyDown}
                            rows={1}
                            disabled={sending}
                        />
                        <div className="tc-input-actions">
                            <label className="tc-attach-btn" title="Attach one or more files (PDF, DOCX, XLSX, JPG, PNG, max 20MB each)">
                                <Paperclip size={14} />
                                <input type="file" hidden multiple accept=".pdf,.docx,.xlsx,.jpg,.png,.jpeg" onChange={handleAttachmentChange} />
                            </label>
                            <span className="tc-char-count">{newMessage.length}/1000</span>
                            <button className="tc-send-btn" onClick={handleSend}
                                disabled={(!newMessage.trim() && attachments.length === 0) || sending} aria-label="Send">
                                {sending ? <Loader2 size={14} className="tc-spin" /> : <Send size={14} />}
                            </button>
                        </div>
                    </div>
                </div>
                {attachments.length > 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 6 }}>
                        {attachments.map((file, idx) => (
                            <div className="tc-attach-preview" key={`${file.name}-${idx}`}>
                                <Paperclip size={12} />
                                <span>{file.name}</span>
                                <button
                                    className="tc-attach-remove"
                                    onClick={() => setAttachments(attachments.filter((_, i) => i !== idx))}
                                    aria-label={`Remove ${file.name}`}
                                >
                                    <X size={14} />
                                </button>
                            </div>
                        ))}
                        <span style={{ fontSize: 11, color: '#94a3b8' }}>
                            {attachments.length} file{attachments.length === 1 ? '' : 's'} selected
                        </span>
                    </div>
                )}
                <p className="tc-hint">Shift + Enter for new line</p>
            </div>
        </div>
    );
};

export default TaskComments;