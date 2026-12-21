import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import TaskView, { TaskViewTask } from '../components/TaskView/TaskView';
import FomsEndorsementPanel from '../components/FomsFinancialMetrics/FomsEndorsementPanel';
import FomsGraphRoutingPanel from '../components/FomsFinancialMetrics/FomsGraphRoutingPanel';
import CollectionFollowUpList from '../components/FomsFinancialMetrics/CollectionFollowUpList';
import SubmitCorrectionModal from '../components/LiquidationCorrections/SubmitCorrectionModal';
import LiquidationCorrectionsView from '../components/LiquidationCorrections/LiquidationCorrectionsView';
import { FomsOverdueAlertItem } from '../components/FomsFinancialMetrics/types';
import { LiquidationTaskItem } from '../components/LiquidationCorrections/types';
import { validateProofFile, PROOF_MAX_BYTES } from '../services/fomsProofUpload';
import api from '../api';

vi.mock('recharts', async () => {
    const actual: any = await vi.importActual('recharts');
    return {
        ...actual,
        ResponsiveContainer: ({ children }: any) => <div className="recharts-responsive-container">{children}</div>,
    };
});

vi.mock('../api', () => ({
    default: {
        get: vi.fn(),
        post: vi.fn(),
        put: vi.fn(),
        patch: vi.fn(() => Promise.resolve({ data: { isSuccess: true } })),
        upload: vi.fn(),
    },
}));

const mockToastSuccess = vi.fn();
const mockToastError = vi.fn();
vi.mock('../components/Toast/Toast', () => ({
    useToast: () => ({ success: mockToastSuccess, error: mockToastError, info: vi.fn() }),
}));

const SIGNED_URL = 'https://stars.example/api/foms-integration/attachments/att-1/download?sig=abc';

const pdfFile = (name = 'signed-copy.pdf') => new File(['%PDF-1.4'], name, { type: 'application/pdf' });

/** A File whose reported size exceeds the 10 MB proof limit without allocating it. */
const oversizedFile = () => {
    const f = new File(['x'], 'huge.pdf', { type: 'application/pdf' });
    Object.defineProperty(f, 'size', { value: PROOF_MAX_BYTES + 1 });
    return f;
};

const mockUploadSuccess = () =>
    (api.upload as any).mockResolvedValue({
        data: { isSuccess: true, data: { attachmentId: 'att-1', fileName: 'signed-copy.pdf', signedUrl: SIGNED_URL } },
    });

describe('QA Dec 19 Phase 4 — STARS frontend (Defects #97, #99, #100 UI, #101)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
        (api.get as any).mockResolvedValue({ data: { isSuccess: true, data: [] } });
        (api.post as any).mockResolvedValue({ data: { isSuccess: true } });
        (api.put as any).mockResolvedValue({ data: { isSuccess: true, data: {} } });
    });

    describe('proof file validation', () => {
        it('accepts pdf/png/jpg/jpeg/webp and rejects other extensions, empty and oversized files', () => {
            for (const name of ['a.pdf', 'a.PNG', 'a.jpg', 'a.jpeg', 'a.webp']) {
                expect(validateProofFile(new File(['x'], name))).toBeNull();
            }
            expect(validateProofFile(new File(['x'], 'malware.exe'))).toMatch(/Unsupported file format/);
            expect(validateProofFile(new File(['x'], 'script.sh'))).toMatch(/Unsupported file format/);
            expect(validateProofFile(new File(['x'], 'noextension'))).toMatch(/Unsupported file format/);
            expect(validateProofFile(new File([], 'empty.pdf'))).toMatch(/empty/);
            expect(validateProofFile(oversizedFile())).toMatch(/10MB/);
        });
    });

    // ── Defect #97: Record Client Receiving Endorsement uses a file upload ──
    describe('Defect #97 — TaskView endorsement modal', () => {
        const endorsementTask: TaskViewTask = {
            taskId: 'c201a9e3-4f2b-42e1-884b-703c90e22001',
            taskTitle: '[FOMS Endorsement] Invoice INV-2026-8810 - Horizon Retail Holdings Inc.',
            taskDescription: 'Deliver finalized invoice INV-2026-8810 to client Horizon Retail Holdings Inc.\nAmount: ₱89,500.00',
            priority: 'High',
            dueAt: new Date(Date.now() + 86400000).toISOString(),
            taskStatus: 'In Progress',
            assignedEmployee: 'Jane Coordinator',
            assignedTo: 'Jane Coordinator',
            createdByEmployee: 'Mark Manager',
            createdAt: new Date().toISOString(),
        };

        const openModal = async () => {
            render(<TaskView task={endorsementTask} />);
            fireEvent.click(await screen.findByRole('button', { name: /record signed copy & trigger 30-day term/i }));
            expect(screen.getByText('Record Client Receiving Endorsement')).toBeInTheDocument();
        };

        it('replaces the URL text box with a file picker', async () => {
            await openModal();
            expect(document.querySelector('input[type="url"]')).toBeNull();
            const input = screen.getByTestId('tv-signed-copy-file-input');
            expect(input).toHaveAttribute('type', 'file');
            expect(input).toHaveAttribute('accept', '.pdf,.png,.jpg,.jpeg,.webp');
        });

        it('uploads the file via upload-proof and sends the signed URL to sign-endorsement', async () => {
            mockUploadSuccess();
            await openModal();

            fireEvent.change(screen.getByTestId('tv-signed-copy-file-input'), { target: { files: [pdfFile()] } });
            expect(screen.getByTestId('tv-signed-copy-file-input-selected')).toHaveTextContent('signed-copy.pdf');

            fireEvent.click(screen.getByRole('button', { name: /record & transmit to foms/i }));

            await waitFor(() => {
                expect(api.put).toHaveBeenCalledWith(
                    `/api/foms-integration/tasks/${endorsementTask.taskId}/sign-endorsement`,
                    expect.objectContaining({ signedCopyUrl: SIGNED_URL })
                );
            });
            expect(api.upload).toHaveBeenCalledWith(
                `/api/foms-integration/tasks/${endorsementTask.taskId}/upload-proof`,
                expect.any(FormData),
                expect.anything()
            );
        });

        it('rejects a disallowed extension and an oversized file without uploading', async () => {
            await openModal();
            const input = screen.getByTestId('tv-signed-copy-file-input');

            fireEvent.change(input, { target: { files: [new File(['x'], 'payload.exe')] } });
            expect(screen.getByRole('alert')).toHaveTextContent(/Unsupported file format/);
            expect(screen.queryByTestId('tv-signed-copy-file-input-selected')).not.toBeInTheDocument();

            fireEvent.change(input, { target: { files: [oversizedFile()] } });
            expect(screen.getByRole('alert')).toHaveTextContent(/10MB/);
            expect(api.upload).not.toHaveBeenCalled();
        });

        it('does not call sign-endorsement when the upload fails', async () => {
            (api.upload as any).mockRejectedValue({ response: { data: { message: 'You do not have access to this task.' } } });
            await openModal();

            fireEvent.change(screen.getByTestId('tv-signed-copy-file-input'), { target: { files: [pdfFile()] } });
            fireEvent.click(screen.getByRole('button', { name: /record & transmit to foms/i }));

            await waitFor(() => expect(mockToastError).toHaveBeenCalledWith('You do not have access to this task.'));
            expect(api.put).not.toHaveBeenCalledWith(expect.stringContaining('/sign-endorsement'), expect.anything());
        });
    });

    describe('Defect #97 — FomsEndorsementPanel sign-off modal', () => {
        const endorsementTasks = [{
            id: 'c201a9e3-4f2b-42e1-884b-703c90e22004',
            taskNumber: 'TK82C104',
            title: '[FOMS Endorsement] Invoice INV-2026-8813 - Bayan Logistics & Supply Corp.',
            description: 'Deliver finalized invoice INV-2026-8813 to client Bayan Logistics & Supply Corp.\nAmount: ₱320,000.00',
            status: 1,
            deadline: new Date(Date.now() + 30 * 86400000).toISOString(),
            assignees: [{ fullName: 'Jane Coordinator' }],
            createdAt: new Date().toISOString(),
            updatedAt: null,
        }];

        beforeEach(() => {
            (api.get as any).mockImplementation((url: string) => {
                if (url.includes('/api/foms-integration/endorsements')) return Promise.reject(new Error('fallback'));
                if (url.includes('[FOMS Endorsement]')) {
                    return Promise.resolve({ data: { isSuccess: true, data: { items: endorsementTasks } } });
                }
                return Promise.resolve({ data: { isSuccess: true, data: [] } });
            });
        });

        const openSignOff = async () => {
            render(<FomsEndorsementPanel initialSubTab="active" />);
            await screen.findByText('INV-2026-8813');
            fireEvent.click(screen.getAllByRole('button', { name: /actions/i })[0]);
            fireEvent.click(screen.getByRole('button', { name: /record sign-off/i }));
        };

        it('uploads the signed copy and submits the returned signed URL', async () => {
            mockUploadSuccess();
            await openSignOff();

            expect(document.querySelector('input[type="url"]')).toBeNull();
            fireEvent.change(screen.getByTestId('foms-signed-copy-file-input'), { target: { files: [pdfFile()] } });
            fireEvent.click(screen.getByRole('button', { name: /confirm endorsement & sync to foms/i }));

            await waitFor(() => {
                expect(api.put).toHaveBeenCalledWith(
                    '/api/foms-integration/tasks/c201a9e3-4f2b-42e1-884b-703c90e22004/sign-endorsement',
                    expect.objectContaining({ signedCopyUrl: SIGNED_URL })
                );
            });
        });

        it('rejects a disallowed extension and an oversized file without uploading or signing', async () => {
            await openSignOff();
            const input = screen.getByTestId('foms-signed-copy-file-input');

            for (const bad of [new File(['MZ'], 'setup.exe'), new File(['#!/bin/sh'], 'run.sh'), oversizedFile()]) {
                fireEvent.change(input, { target: { files: [bad] } });
                expect(await screen.findByRole('alert')).toBeInTheDocument();
            }

            expect(api.upload).not.toHaveBeenCalled();
            expect(api.put).not.toHaveBeenCalled();
        });

        it('stops and reports an error when the upload fails', async () => {
            (api.upload as any).mockRejectedValue(new Error('File upload failed.'));
            await openSignOff();

            fireEvent.change(screen.getByTestId('foms-signed-copy-file-input'), { target: { files: [pdfFile()] } });
            fireEvent.click(screen.getByRole('button', { name: /confirm endorsement & sync to foms/i }));

            await waitFor(() => expect(mockToastError).toHaveBeenCalledWith('File upload failed.'));
            expect(api.put).not.toHaveBeenCalled();
            expect(mockToastSuccess).not.toHaveBeenCalled();
        });
    });

    // ── Defect #99: Completed Collection Routes ──
    describe('Defect #99 — Completed Collection Routes', () => {
        const baseAlert = {
            clientAccountId: 'CLI-001',
            amountDue: 50000,
            dueDate: new Date(Date.now() - 10 * 86400000).toISOString(),
            daysOverdue: 10,
            agingStatus: '1-30',
            alertTimestamp: new Date().toISOString(),
            assignedCoordinatorName: 'Jane Coordinator',
        };
        const alerts: FomsOverdueAlertItem[] = [
            { ...baseAlert, id: 'a1', invoiceNumber: 'INV-ACTIVE-1', clientName: 'Active Client', starsTaskId: 'task-active', starsTaskNumber: 'TK-A', taskStatus: 'InProgress' },
            {
                ...baseAlert, id: 'a2', invoiceNumber: 'INV-DONE-2', clientName: 'Done Client', starsTaskId: 'task-done', starsTaskNumber: 'TK-D',
                taskStatus: 'Completed', outcome: 'Promised to Pay', actionTaken: 'Phone Call',
                promisedPaymentDate: '2026-12-28T00:00:00Z', outcomeNotes: 'Client will settle by month end.', completedAt: '2026-12-19T08:00:00Z',
            },
        ];

        beforeEach(() => {
            (api.get as any).mockImplementation((url: string) => {
                if (url === '/api/foms-integration/collection-alerts') {
                    return Promise.resolve({ data: { isSuccess: true, data: alerts } });
                }
                return Promise.resolve({ data: { isSuccess: true, data: [] } });
            });
        });

        it('shows a Completed Collection Routes tab with its own count and the recorded outcome', async () => {
            render(<FomsGraphRoutingPanel />);

            const completedTab = await screen.findByTestId('collection-completed-tab');
            await waitFor(() => expect(within(completedTab).getByText('1')).toBeInTheDocument());
            expect(within(screen.getByTestId('collection-active-tab')).getByText('1')).toBeInTheDocument();

            fireEvent.click(completedTab);
            expect(screen.getByText('COLLECTION OUTCOME')).toBeInTheDocument();
            expect(screen.queryByText('INV-ACTIVE-1')).not.toBeInTheDocument();

            const outcome = screen.getByTestId('completed-outcome-INV-DONE-2');
            expect(outcome).toHaveTextContent('Promised to Pay');
            expect(outcome).toHaveTextContent('Phone Call');
            expect(outcome).toHaveTextContent('Client will settle by month end.');
            expect(outcome).toHaveTextContent(new Date('2026-12-28T00:00:00Z').toLocaleDateString());
            expect(outcome).toHaveTextContent(/Completed/);
        });

        it('keeps completed tasks out of Active and offers no outcome recording for them', async () => {
            render(<FomsGraphRoutingPanel />);
            fireEvent.click(await screen.findByTestId('collection-active-tab'));

            await screen.findByText('INV-ACTIVE-1');
            expect(screen.queryByText('INV-DONE-2')).not.toBeInTheDocument();

            fireEvent.click(screen.getByTestId('collection-completed-tab'));
            fireEvent.click(screen.getByRole('button', { name: /actions/i }));
            expect(screen.queryByRole('button', { name: /record collection outcome/i })).not.toBeInTheDocument();
        });

        it('resends the saved outcome of a completed route to FOMS unchanged (Round 2, Defect #99)', async () => {
            mockToastSuccess.mockClear();
            mockToastError.mockClear();
            (api.post as any).mockReset();
            (api.post as any).mockRejectedValueOnce({
                response: { status: 400, data: { isSuccess: false, code: 'FOMS_SYNC_FAILED', message: 'FOMS returned HTTP 503' } },
            });
            (api.post as any).mockResolvedValueOnce({ data: { isSuccess: true } });
            // The stored sync status of the completed route says FOMS never received it.
            (api.get as any).mockImplementation((url: string) => Promise.resolve(url === '/api/foms-integration/collection-alerts'
                ? { data: { isSuccess: true, data: alerts.map(a => a.id === 'a2' ? { ...a, fomsSyncStatus: 'Failed', lastSyncError: 'FOMS returned HTTP 500' } : a) } }
                : { data: { isSuccess: true, data: [] } }));

            render(<FomsGraphRoutingPanel />);
            fireEvent.click(await screen.findByTestId('collection-completed-tab'));
            await screen.findByText('INV-DONE-2');
            expect(screen.getByTestId('collection-sync-failed-INV-DONE-2')).toBeInTheDocument();

            fireEvent.click(screen.getByRole('button', { name: /actions/i }));
            fireEvent.click(screen.getByRole('button', { name: /resend outcome to foms/i }));
            await waitFor(() => expect(mockToastError).toHaveBeenCalledWith(expect.stringContaining('FOMS returned HTTP 503')));
            expect(api.post).toHaveBeenCalledWith('/api/foms-integration/tasks/task-done/collection-outcome', {
                outcome: 'Promised to Pay',
                promisedPaymentDate: '2026-12-28T00:00:00Z',
                actionTaken: 'Phone Call',
                notes: 'Client will settle by month end.',
            });

            fireEvent.click(screen.getByRole('button', { name: /actions/i }));
            fireEvent.click(screen.getByRole('button', { name: /resend outcome to foms/i }));
            await waitFor(() => expect(mockToastSuccess).toHaveBeenCalledWith('Collection outcome for INV-DONE-2 resent to FOMS.'));
            expect(screen.queryByTestId('collection-sync-failed-INV-DONE-2')).not.toBeInTheDocument();
        });

        it('moves a task from Active to Completed as soon as its outcome is recorded', async () => {
            // After the outcome is posted the backend reports the task as Completed.
            let posted = false;
            (api.post as any).mockImplementation(() => { posted = true; return Promise.resolve({ data: { isSuccess: true } }); });
            (api.get as any).mockImplementation((url: string) => {
                if (url === '/api/foms-integration/collection-alerts') {
                    const data = posted
                        ? alerts.map(a => a.id === 'a1' ? { ...a, taskStatus: 'Completed', outcome: 'Promised to Pay' } : a)
                        : alerts;
                    return Promise.resolve({ data: { isSuccess: true, data } });
                }
                return Promise.resolve({ data: { isSuccess: true, data: [] } });
            });
            render(<FomsGraphRoutingPanel />);
            fireEvent.click(await screen.findByTestId('collection-active-tab'));
            await screen.findByText('INV-ACTIVE-1');

            fireEvent.click(screen.getByRole('button', { name: /actions/i }));
            fireEvent.click(screen.getByRole('button', { name: /record collection outcome/i }));
            fireEvent.submit(screen.getByTestId('graph-collection-outcome-form'));

            await waitFor(() => {
                expect(api.post).toHaveBeenCalledWith('/api/foms-integration/tasks/task-active/collection-outcome', expect.anything());
            });
            await waitFor(() => expect(within(screen.getByTestId('collection-completed-tab')).getByText('2')).toBeInTheDocument());
            expect(within(screen.getByTestId('collection-active-tab')).getByText('0')).toBeInTheDocument();
            expect(screen.queryByText('INV-ACTIVE-1')).not.toBeInTheDocument();
        });

        it('CollectionFollowUpList filters to completed routes and shows their outcome', () => {
            render(<CollectionFollowUpList alerts={alerts} showFilters={true} />);

            fireEvent.change(screen.getByTestId('collection-task-status-filter'), { target: { value: 'completed' } });
            expect(screen.queryByTestId('collection-row-INV-ACTIVE-1')).not.toBeInTheDocument();
            expect(screen.getByTestId('collection-row-INV-DONE-2')).toBeInTheDocument();
            expect(screen.getByTestId('collection-outcome-INV-DONE-2')).toHaveTextContent('Promised to Pay');

            fireEvent.change(screen.getByTestId('collection-task-status-filter'), { target: { value: 'active' } });
            expect(screen.getByTestId('collection-row-INV-ACTIVE-1')).toBeInTheDocument();
            expect(screen.queryByTestId('collection-row-INV-DONE-2')).not.toBeInTheDocument();
        });
    });

    // ── Defect #101: priority removed, corrected receipts uploaded as a file ──
    describe('Defect #101 — Liquidation corrections', () => {
        const task: LiquidationTaskItem = {
            id: 'task-liq-1',
            taskId: 'task-liq-1',
            taskNumber: 'TK-LIQ-1',
            requestId: 'LIQ-2026-0001',
            requester: 'Juan Dela Cruz',
            liquidationStatus: 'For Correction',
            correctionReason: 'Toll receipt unreadable',
            fomsSyncStatus: 'Pending',
            taskStatus: 'InProgress',
        } as LiquidationTaskItem;

        it('requires a corrected receipts file before submitting', async () => {
            render(<SubmitCorrectionModal isOpen={true} task={task} onClose={vi.fn()} />);

            expect(screen.queryByTestId('corrected-receipts-url-input')).not.toBeInTheDocument();
            fireEvent.click(screen.getByTestId('submit-correction-confirm-btn'));

            expect(await screen.findByTestId('submission-error-msg')).toHaveTextContent(/upload the corrected receipts file/i);
            expect(api.upload).not.toHaveBeenCalled();
            expect(api.post).not.toHaveBeenCalled();
        });

        it('rejects an oversized receipt file', () => {
            render(<SubmitCorrectionModal isOpen={true} task={task} onClose={vi.fn()} />);
            fireEvent.change(screen.getByTestId('corrected-receipts-file-input'), { target: { files: [oversizedFile()] } });
            expect(screen.getByTestId('submission-error-msg')).toHaveTextContent(/10MB/);
        });

        it('rejects disallowed receipt file types (.exe, .sh) without uploading or submitting', () => {
            render(<SubmitCorrectionModal isOpen={true} task={task} onClose={vi.fn()} />);
            for (const bad of [new File(['MZ'], 'setup.exe'), new File(['#!/bin/sh'], 'run.sh')]) {
                fireEvent.change(screen.getByTestId('corrected-receipts-file-input'), { target: { files: [bad] } });
                expect(screen.getByTestId('submission-error-msg')).toBeInTheDocument();
            }
            expect(api.upload).not.toHaveBeenCalled();
            expect(api.post).not.toHaveBeenCalled();
        });

        it('lets a resubmission keep the receipts already on file', async () => {
            const onSuccess = vi.fn();
            const existing = 'https://stars.example/api/foms-integration/attachments/att-old/download?sig=old';
            render(
                <SubmitCorrectionModal
                    isOpen={true}
                    task={{ ...task, correctedReceiptsUrl: existing }}
                    onClose={vi.fn()}
                    onSubmitSuccess={onSuccess}
                />
            );

            expect(screen.getByTestId('existing-corrected-receipts-link')).toHaveAttribute('href', existing);
            fireEvent.change(screen.getByTestId('resolution-remarks-input'), { target: { value: 'Same receipts, clearer scan noted.' } });
            fireEvent.click(screen.getByTestId('submit-correction-confirm-btn'));

            await waitFor(() => {
                expect(api.post).toHaveBeenCalledWith(
                    '/api/foms-integration/liquidation-tasks/task-liq-1/submit-correction',
                    expect.objectContaining({
                        correctedReceiptsUrl: existing,
                        resolutionRemarks: 'Same receipts, clearer scan noted.',
                        remarks: 'Same receipts, clearer scan noted.',
                    })
                );
            });
            expect(api.upload).not.toHaveBeenCalled();
            expect(onSuccess).toHaveBeenCalled();
        });

        it('shows no priority classification in the Liquidation Corrections view', async () => {
            (api.get as any).mockImplementation((url: string) =>
                url === '/api/foms-integration/liquidation-tasks'
                    ? Promise.resolve({ data: { isSuccess: true, data: [task] } })
                    : Promise.resolve({ data: { isSuccess: true, data: [] } }));

            render(<LiquidationCorrectionsView />);

            expect(await screen.findByText('REJECTED / OVERDUE')).toBeInTheDocument();
            expect(screen.queryByText(/Urgent Priority Flag/i)).not.toBeInTheDocument();
            expect(screen.queryByTestId('priority-filter')).not.toBeInTheDocument();
            expect(screen.queryAllByTestId('priority-badge')).toHaveLength(0);
        });
    });
});
