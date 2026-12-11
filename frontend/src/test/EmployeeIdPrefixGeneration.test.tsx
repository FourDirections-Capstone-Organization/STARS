import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import {
    AddEmployeeModal,
    sanitizeEmployeeIdPrefix,
    isValidNewEmployeeNumber,
} from '../Pages/SystemAdmin_Dashboard/SystemAdmin_Dashboard';
import { ToastProvider } from '../components/Toast/Toast';
import api from '../api';

vi.mock('../api', () => ({
    default: {
        get: vi.fn(),
        post: vi.fn(),
        put: vi.fn(),
        patch: vi.fn(),
        delete: vi.fn(),
    },
}));

const NEXT_ID_URL = '/api/User/next-employee-number?prefix=';

/** Mirrors the backend: a per-prefix sequence that starts at 001. */
function mockNextEmployeeNumber(existing: Record<string, number> = {}) {
    (api.get as any).mockImplementation((url: string) => {
        if (url.startsWith(NEXT_ID_URL)) {
            const prefix = decodeURIComponent(url.slice(NEXT_ID_URL.length));
            const next = (existing[prefix] ?? 0) + 1;
            return Promise.resolve({ data: { isSuccess: true, data: `${prefix}-${String(next).padStart(3, '0')}` } });
        }
        return Promise.resolve({ data: { isSuccess: true, data: [] } });
    });
}

function nextIdCalls(): string[] {
    return (api.get as any).mock.calls
        .map((call: unknown[]) => String(call[0]))
        .filter((url: string) => url.startsWith(NEXT_ID_URL));
}

function renderModal() {
    const onSuccess = vi.fn();
    render(
        <ToastProvider>
            <AddEmployeeModal onClose={vi.fn()} onSuccess={onSuccess} />
        </ToastProvider>
    );
    return { onSuccess };
}

const prefixInput = () => screen.getByLabelText('Employee ID prefix') as HTMLInputElement;
const sequenceInput = () => screen.getByLabelText('Auto-assigned employee number') as HTMLInputElement;
const submitButton = () => screen.getByRole('button', { name: /Register Employee/i });

describe('Employee ID prefix helpers', () => {
    it('sanitizeEmployeeIdPrefix keeps letters only, uppercased, at most 3', () => {
        expect(sanitizeEmployeeIdPrefix('mgr')).toBe('MGR');
        expect(sanitizeEmployeeIdPrefix('m1!g2r')).toBe('MGR');
        expect(sanitizeEmployeeIdPrefix('crdx')).toBe('CRD');
        expect(sanitizeEmployeeIdPrefix('12-')).toBe('');
    });

    it('isValidNewEmployeeNumber accepts AAA-NNN with a sequence of at least 1', () => {
        expect(isValidNewEmployeeNumber('MGR-001')).toBe(true);
        expect(isValidNewEmployeeNumber('EMP-1000')).toBe(true);
        expect(isValidNewEmployeeNumber('EMP-000')).toBe(false);
        expect(isValidNewEmployeeNumber('mgr-001')).toBe(false);
        expect(isValidNewEmployeeNumber('0001')).toBe(false);
        expect(isValidNewEmployeeNumber('EMP-01')).toBe(false);
    });
});

describe('AddEmployeeModal: 3-letter prefix and auto-numbered Employee ID', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockNextEmployeeNumber();
    });

    it('opens with the EMP prefix and previews EMP-001', async () => {
        renderModal();

        expect(prefixInput().value).toBe('EMP');
        await waitFor(() => expect(sequenceInput().value).toBe('001'));
        expect(nextIdCalls()).toEqual([`${NEXT_ID_URL}EMP`]);
        expect(screen.getByText('EMP-001')).toBeInTheDocument();
        expect(screen.getByText('Employee #EMP-001')).toBeInTheDocument();
    });

    it('uppercases a lowercase prefix immediately and fetches its next ID', async () => {
        renderModal();
        await waitFor(() => expect(sequenceInput().value).toBe('001'));

        fireEvent.change(prefixInput(), { target: { value: 'mgr' } });

        expect(prefixInput().value).toBe('MGR');
        expect(prefixInput()).toHaveAttribute('autocapitalize', 'characters');
        expect(prefixInput().style.textTransform).toBe('uppercase');
        await waitFor(() => expect(nextIdCalls()).toContain(`${NEXT_ID_URL}MGR`));
        await waitFor(() => expect(screen.getByText('Employee #MGR-001')).toBeInTheDocument());
        expect(sequenceInput().value).toBe('001');
    });

    it('strips non-letters from typed or pasted text', async () => {
        renderModal();

        fireEvent.change(prefixInput(), { target: { value: 'm1!g2r' } });

        expect(prefixInput().value).toBe('MGR');
        await waitFor(() => expect(screen.getByText('Employee #MGR-001')).toBeInTheDocument());
    });

    it('continues the sequence of an existing prefix', async () => {
        mockNextEmployeeNumber({ CRD: 1 });
        renderModal();

        fireEvent.click(screen.getByRole('button', { name: 'CRD' }));

        await waitFor(() => expect(screen.getByText('Employee #CRD-002')).toBeInTheDocument());
        expect(screen.getByRole('button', { name: 'CRD' })).toHaveAttribute('aria-pressed', 'true');
    });

    it('does not fetch, shows an error and keeps submit disabled while the prefix has fewer than 3 letters', async () => {
        renderModal();
        await waitFor(() => expect(sequenceInput().value).toBe('001'));
        (api.get as any).mockClear();

        fireEvent.change(prefixInput(), { target: { value: 'MG' } });

        expect(screen.getByText(/Enter a 3-letter prefix/i)).toBeInTheDocument();
        expect(sequenceInput().value).toBe('');
        expect(submitButton()).toBeDisabled();
        await new Promise(r => setTimeout(r, 300));
        expect(nextIdCalls()).toEqual([]);
    });

    it('rejects a server ID for another prefix or ending in -000', async () => {
        (api.get as any).mockImplementation((url: string) =>
            url.startsWith(NEXT_ID_URL)
                ? Promise.resolve({ data: { isSuccess: true, data: 'EMP-000' } })
                : Promise.resolve({ data: { isSuccess: true, data: [] } }));
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        renderModal();

        await waitFor(() => expect(screen.getByText(/Could not generate employee number/i)).toBeInTheDocument());
        expect(sequenceInput().value).toBe('');
        expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
        consoleError.mockRestore();
    });

    it('only the latest prefix updates the preview when typing fast', async () => {
        renderModal();

        fireEvent.change(prefixInput(), { target: { value: 'MGR' } });
        fireEvent.change(prefixInput(), { target: { value: 'CRD' } });

        await waitFor(() => expect(screen.getByText('Employee #CRD-001')).toBeInTheDocument());
        expect(nextIdCalls()).not.toContain(`${NEXT_ID_URL}MGR`);
    });

    it('registers with the uppercase AAA-NNN ID, never a 4-digit number', async () => {
        (api.post as any).mockImplementation((url: string, body: any) => {
            if (url === '/api/Auth/verify-password') return Promise.resolve({ data: { isSuccess: true } });
            if (url === '/api/User/register') {
                return Promise.resolve({ data: { isSuccess: true, data: { employeeNumber: body.employeeNumber, role: 'Accountant' } } });
            }
            return Promise.resolve({ data: { isSuccess: true } });
        });
        const { onSuccess } = renderModal();

        fireEvent.change(prefixInput(), { target: { value: 'mgr' } });
        await waitFor(() => expect(screen.getByText('Employee #MGR-001')).toBeInTheDocument());

        // FOMS only, so no STARS department/position is needed
        const checkboxes = screen.getAllByRole('checkbox');
        fireEvent.click(checkboxes[2]); // FOMS on
        fireEvent.click(checkboxes[0]); // STARS off

        fireEvent.change(screen.getByLabelText(/First Name/i), { target: { value: 'Maria' } });
        fireEvent.change(screen.getByLabelText(/Last Name/i), { target: { value: 'Santos' } });
        fireEvent.change(screen.getByLabelText(/Email Address/i), { target: { value: 'maria.santos@speedex.test' } });
        fireEvent.change(screen.getByLabelText(/Contact Number/i), { target: { value: '09171234567' } });

        await waitFor(() => expect(submitButton()).not.toBeDisabled());
        fireEvent.click(submitButton());

        const passwordInput = await screen.findByPlaceholderText(/Enter your password to confirm/i);
        fireEvent.change(passwordInput, { target: { value: 'Manager#Pass1' } });
        const confirmButtons = screen.getAllByRole('button', { name: /Register Employee/i });
        fireEvent.click(confirmButtons[confirmButtons.length - 1]);

        await waitFor(() =>
            expect(api.post).toHaveBeenCalledWith('/api/User/register', expect.objectContaining({ employeeNumber: 'MGR-001' })));
        const payload = (api.post as any).mock.calls.find((c: unknown[]) => c[0] === '/api/User/register')[1];
        expect(payload.employeeNumber).toMatch(/^[A-Z]{3}-[0-9]{3,}$/);
        expect(payload.employeeNumber).not.toMatch(/^\d{4}$/);
        expect(payload.targetSystems).toEqual(['FOMS']);
        await waitFor(() => expect(onSuccess).toHaveBeenCalledWith(expect.objectContaining({ employeeNumber: 'MGR-001' })));
    });
});
