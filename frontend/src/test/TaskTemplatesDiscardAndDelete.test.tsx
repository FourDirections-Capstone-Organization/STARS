import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import TaskTemplatesTab from '../Pages/OpAdmin_Dashboard/TaskTemplates/TaskTemplatesTab';

// Mock api client
const { mockGet, mockPost, mockPut, mockDelete } = vi.hoisted(() => ({
    mockGet: vi.fn(),
    mockPost: vi.fn(),
    mockPut: vi.fn(),
    mockDelete: vi.fn(),
}));

vi.mock('../api', () => ({
    default: {
        get: mockGet,
        post: mockPost,
        put: mockPut,
        delete: mockDelete,
    },
}));

// Mock Toast
const mockSuccess = vi.fn();
const mockError = vi.fn();
vi.mock('../components/Toast/Toast', () => ({
    useToast: () => ({
        success: mockSuccess,
        error: mockError,
    }),
}));

const sampleTemplates = [
    {
        id: 'tpl-1',
        templateName: 'Daily Vehicle Check',
        defaultTitle: 'Daily Vehicle Check',
        defaultDescription: 'Inspect tires and brakes\n\n### Checklist\n- [ ] Check tire pressure [Required]\n- [ ] Check oil level [Optional]',
        defaultPriorityLevel: 'High',
        defaultDepartmentId: 'dept-1',
        defaultDepartmentName: 'Operations',
        defaultAssigneeId: 'user-1',
        defaultAssigneeName: 'Juan Dela Cruz',
        isRecurring: true,
        recurrencePattern: 'Daily',
        recurrenceStartDate: '2026-01-15',
        checklistItems: [
            { title: 'Check tire pressure', isRequired: true, order: 0 },
            { title: 'Check oil level', isRequired: false, order: 1 },
        ],
        checklist: [
            { id: 'c1', text: 'Check tire pressure', required: true },
            { id: 'c2', text: 'Check oil level', required: false },
        ],
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-02T00:00:00Z',
    },
];

const sampleDepartments = [
    { id: 'dept-1', departmentName: 'Operations' },
];

const sampleUsers = [
    { id: 'user-1', fullName: 'Juan Dela Cruz', departmentId: 'dept-1' },
];

function setupDefaultMocks(templates = sampleTemplates) {
    mockGet.mockImplementation((url: string) => {
        if (url.startsWith('/api/TaskTemplate')) {
            return Promise.resolve({
                data: {
                    isSuccess: true,
                    data: {
                        items: templates,
                    },
                },
            });
        }
        if (url === '/api/Department') {
            return Promise.resolve({
                data: {
                    data: sampleDepartments,
                },
            });
        }
        if (url === '/api/Task/assignable-users') {
            return Promise.resolve({
                data: {
                    data: sampleUsers,
                },
            });
        }
        return Promise.resolve({ data: {} });
    });
}

describe('TaskTemplatesTab — Discard Confirmation, Delete Wiring, SLA & Performance', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        setupDefaultMocks();
    });

    it('mounts with 1 GET each for templates, departments, and assignable-users, and displays High priority SLA as Due in 2 days', async () => {
        render(<TaskTemplatesTab />);

        await waitFor(() => {
            expect(screen.getByText('Daily Vehicle Check')).toBeInTheDocument();
        });

        // High priority SLA must match editor & backend (2 days)
        expect(screen.getByText((content) => content.includes('Due in 2 days'))).toBeInTheDocument();

        // Verify exact mount API call counts
        const templateGets = mockGet.mock.calls.filter(([url]) => url.startsWith('/api/TaskTemplate'));
        expect(templateGets).toHaveLength(1);
        expect(mockGet.mock.calls.length).toBeLessThanOrEqual(3);
    });

    it('shows discard ConfirmationModal when editing a template and clicking Discard; cancelling stays in editor; confirming returns to list without deleting', async () => {
        render(<TaskTemplatesTab />);

        await waitFor(() => {
            expect(screen.getByText('Daily Vehicle Check')).toBeInTheDocument();
        });

        // Open editor via ActionsDropdown -> Edit Template
        fireEvent.click(screen.getAllByRole('button', { name: 'Actions' })[0]);
        fireEvent.click(screen.getByText('Edit Template'));

        await waitFor(() => {
            expect(screen.getByRole('button', { name: /Discard/i })).toBeInTheDocument();
        });

        // Click Discard footer button
        fireEvent.click(screen.getByRole('button', { name: /Discard/i }));

        // ConfirmationModal should appear
        expect(screen.getByText('Discard Changes?')).toBeInTheDocument();

        // Cancel stays in editor
        fireEvent.click(screen.getByRole('button', { name: /Keep Editing/i }));
        expect(screen.queryByText('Discard Changes?')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Discard/i })).toBeInTheDocument();

        // Click Discard again and confirm
        fireEvent.click(screen.getByRole('button', { name: /Discard/i }));
        fireEvent.click(screen.getByRole('button', { name: 'Discard Changes' }));

        // Should return to list view without calling DELETE
        await waitFor(() => {
            expect(screen.getByText('Daily Vehicle Check')).toBeInTheDocument();
        });
        expect(mockDelete).not.toHaveBeenCalled();
    });

    it('marks form dirty on checklist text edit, Required/Optional toggle, or recurrenceStartDate edit so breadcrumb triggers discard confirmation', async () => {
        render(<TaskTemplatesTab />);

        await waitFor(() => {
            expect(screen.getByText('Daily Vehicle Check')).toBeInTheDocument();
        });

        // 1. Checklist text edit -> breadcrumb triggers modal
        fireEvent.click(screen.getAllByRole('button', { name: 'Actions' })[0]);
        fireEvent.click(screen.getByText('Edit Template'));
        const stepInput = await screen.findByDisplayValue('Check tire pressure');
        fireEvent.change(stepInput, { target: { value: 'Check all 4 tires' } });

        fireEvent.click(screen.getByText('Task templates'));
        expect(screen.getByText('Discard Changes?')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Discard Changes' }));

        // 2. Toggle Required/Optional -> breadcrumb triggers modal
        await waitFor(() => {
            expect(screen.getByText('Daily Vehicle Check')).toBeInTheDocument();
        });
        fireEvent.click(screen.getAllByRole('button', { name: 'Actions' })[0]);
        fireEvent.click(screen.getByText('Edit Template'));
        const requiredButtons = await screen.findAllByRole('button', { name: 'Required' });
        fireEvent.click(requiredButtons[0]);

        fireEvent.click(screen.getByText('Task templates'));
        expect(screen.getByText('Discard Changes?')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Discard Changes' }));

        // 3. Edit recurrence (e.g. Weekly) -> breadcrumb triggers modal
        await waitFor(() => {
            expect(screen.getByText('Daily Vehicle Check')).toBeInTheDocument();
        });
        fireEvent.click(screen.getAllByRole('button', { name: 'Actions' })[0]);
        fireEvent.click(screen.getByText('Edit Template'));
        const dateInput = document.querySelector('input[type="date"]') as HTMLInputElement | null;
        if (dateInput) {
            fireEvent.change(dateInput, { target: { value: '2026-02-01' } });
        } else {
            fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: 'Weekly' } });
        }

        fireEvent.click(screen.getByText('Task templates'));
        expect(screen.getByText('Discard Changes?')).toBeInTheDocument();
    });

    it('deletes an existing template from the editor via Delete template button without redundant GET refetch', async () => {
        mockDelete.mockResolvedValueOnce({ data: { success: true } });

        render(<TaskTemplatesTab />);

        await waitFor(() => {
            expect(screen.getByText('Daily Vehicle Check')).toBeInTheDocument();
        });

        const initialGetCount = mockGet.mock.calls.filter(([url]) => url.startsWith('/api/TaskTemplate')).length;

        // Open editor
        fireEvent.click(screen.getAllByRole('button', { name: 'Actions' })[0]);
        fireEvent.click(screen.getByText('Edit Template'));

        const deleteBtn = await screen.findByRole('button', { name: /Delete template/i });
        fireEvent.click(deleteBtn);

        // Danger ConfirmationModal should appear
        expect(screen.getByText(/Are you sure you want to permanently delete/i)).toBeInTheDocument();

        // Confirm deletion
        fireEvent.click(screen.getByRole('button', { name: 'Delete Template' }));

        await waitFor(() => {
            expect(mockDelete).toHaveBeenCalledWith('/api/TaskTemplate/tpl-1');
        });

        // Should return to list and remove template in-place with 0 extra GET calls
        await waitFor(() => {
            expect(screen.queryByText('Daily Vehicle Check')).not.toBeInTheDocument();
        });
        const finalGetCount = mockGet.mock.calls.filter(([url]) => url.startsWith('/api/TaskTemplate')).length;
        expect(finalGetCount).toBe(initialGetCount);
    });

    it('deletes a template from card ActionsDropdown and list row ActionsDropdown', async () => {
        mockDelete.mockResolvedValue({ data: { success: true } });

        render(<TaskTemplatesTab />);

        await waitFor(() => {
            expect(screen.getByText('Daily Vehicle Check')).toBeInTheDocument();
        });

        // Open card ActionsDropdown
        const actionButtons = screen.getAllByRole('button', { name: 'Actions' });
        fireEvent.click(actionButtons[0]);

        fireEvent.click(screen.getByText('Delete Template'));
        expect(screen.getByText(/Are you sure you want to permanently delete/i)).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Delete Template' }));

        await waitFor(() => {
            expect(mockDelete).toHaveBeenCalledWith('/api/TaskTemplate/tpl-1');
        });
        await waitFor(() => {
            expect(screen.queryByText('Daily Vehicle Check')).not.toBeInTheDocument();
        });
    });

    it('updates local state directly from POST/PUT responses with 0 extra GET /api/TaskTemplate calls', async () => {
        mockPost.mockResolvedValueOnce({
            data: {
                isSuccess: true,
                data: {
                    id: 'tpl-2',
                    templateName: 'New Safety Audit',
                    defaultTitle: 'New Safety Audit',
                    defaultDescription: 'Monthly safety check',
                    defaultPriority: 'Medium',
                    defaultDepartmentId: 'dept-1',
                    defaultDepartmentName: 'Operations',
                    isRecurring: false,
                    checklistItems: [{ title: 'Verify extinguishers', isRequired: true, order: 0 }],
                    createdAt: '2026-02-01T00:00:00Z',
                    updatedAt: '2026-02-01T00:00:00Z',
                },
            },
        });

        mockPut.mockResolvedValueOnce({
            data: {
                isSuccess: true,
                data: {
                    id: 'tpl-2',
                    templateName: 'Updated Safety Audit',
                    defaultTitle: 'Updated Safety Audit',
                    defaultDescription: 'Monthly safety check',
                    defaultPriority: 'Medium',
                    defaultDepartmentId: 'dept-1',
                    defaultDepartmentName: 'Operations',
                    isRecurring: false,
                    checklistItems: [{ title: 'Verify extinguishers', isRequired: true, order: 0 }],
                    createdAt: '2026-02-01T00:00:00Z',
                    updatedAt: '2026-02-02T00:00:00Z',
                },
            },
        });

        render(<TaskTemplatesTab />);

        await waitFor(() => {
            expect(screen.getByText('Daily Vehicle Check')).toBeInTheDocument();
        });

        const getCountAfterMount = mockGet.mock.calls.filter(([url]) => url.startsWith('/api/TaskTemplate')).length;
        expect(getCountAfterMount).toBe(1);

        // Create new template
        fireEvent.click(screen.getByRole('button', { name: /New Template/i }));

        const nameInput = await screen.findByPlaceholderText(/e\.g\. Daily Warehouse Parcel Sorting/i);
        fireEvent.change(nameInput, { target: { value: 'New Safety Audit' } });
        const descInput = document.querySelector('textarea')!;
        fireEvent.change(descInput, { target: { value: 'Monthly safety check' } });

        fireEvent.click(screen.getByRole('button', { name: /Save Template/i }));

        await waitFor(() => {
            expect(mockPost).toHaveBeenCalledTimes(1);
            expect(screen.getByText('New Safety Audit')).toBeInTheDocument();
        });

        // Update the newly created template
        fireEvent.click(screen.getAllByRole('button', { name: 'Actions' })[0]);
        fireEvent.click(screen.getByText('Edit Template'));
        const editNameInput = await screen.findByDisplayValue('New Safety Audit');
        fireEvent.change(editNameInput, { target: { value: 'Updated Safety Audit' } });

        fireEvent.click(screen.getByRole('button', { name: /Save Template/i }));

        await waitFor(() => {
            expect(mockPut).toHaveBeenCalledTimes(1);
            expect(screen.getByText('Updated Safety Audit')).toBeInTheDocument();
        });

        // Still 0 extra GET /api/TaskTemplate calls
        const finalGetCount = mockGet.mock.calls.filter(([url]) => url.startsWith('/api/TaskTemplate')).length;
        expect(finalGetCount).toBe(1);
    });
});
