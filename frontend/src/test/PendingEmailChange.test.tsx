import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import EmployeeDetailPanel from '../Pages/SystemAdmin_Dashboard/EmployeeDetailPanel/EmployeeDetailPanel';
import VerifyEmail from '../Pages/email_verification_page/email_verification_page';
import PendingEmailNotice from '../components/PendingEmailNotice/PendingEmailNotice';
import { emailChangeNotice, storeEmailState } from '../utils/pendingEmail';
import api from '../api';
import { ToastProvider } from '../components/Toast/Toast';

vi.mock('../api', () => ({
    default: {
        get: vi.fn(),
        post: vi.fn(),
        patch: vi.fn(),
        put: vi.fn(),
        delete: vi.fn(),
    },
}));

// The password gate is covered by its own tests; here it authorizes at once so the save itself is exercised
vi.mock('../components/ManagerPasswordGateModal/ManagerPasswordGateModal', () => ({
    ManagerPasswordGateModal: ({ isOpen, onSuccess }: { isOpen: boolean; onSuccess: () => void }) =>
        isOpen ? <button type="button" onClick={onSuccess}>Gate Verify</button> : null,
}));

const mockedApi = api as unknown as Record<'get' | 'post' | 'patch' | 'put' | 'delete', ReturnType<typeof vi.fn>>;

const USER_ID = '11111111-1111-1111-1111-111111111111';
const baseEmployee = {
    id: USER_ID,
    employeeNumber: 'EMP-001',
    employeeName: 'Jane Doe',
    firstName: 'Jane',
    lastName: 'Doe',
    contactNumber: '09171234567',
    role: '1',
    accountStatus: 'Active',
    email: 'jane.doe@example.com',
    isEmailVerified: true,
    allowedSystems: 'DMS',
    targetSystems: ['DMS'],
    dmsRole: 'Encoder',
    pendingEmail: null as string | null,
};

function renderPanel(overrides: Partial<typeof baseEmployee> = {}, onEmployeeUpdated = vi.fn()) {
    render(
        <ToastProvider>
            <EmployeeDetailPanel
                employee={{ ...baseEmployee, ...overrides }}
                onBack={vi.fn()}
                onEmployeeUpdated={onEmployeeUpdated}
            />
        </ToastProvider>
    );
    return onEmployeeUpdated;
}

describe('emailChangeNotice', () => {
    it('names the pending address and the verified one that keeps notifications', () => {
        expect(emailChangeNotice(
            { email: 'old@example.com', pendingEmail: 'new@example.com' },
            { email: 'old@example.com', pendingEmail: null },
        )).toBe('Verification email sent to new@example.com. Notifications will remain on old@example.com until verified.');
    });

    it('reports a corrected address on an unverified account (no pending state)', () => {
        expect(emailChangeNotice(
            { email: 'fixed@example.com', pendingEmail: null },
            { email: 'typo@example.con' },
        )).toBe('Verification email sent to fixed@example.com.');
    });

    it('returns null when no link was sent (unchanged or the same pending address re-submitted)', () => {
        expect(emailChangeNotice({ email: 'a@example.com', pendingEmail: null }, { email: 'a@example.com' })).toBeNull();
        expect(emailChangeNotice(
            { email: 'a@example.com', pendingEmail: 'B@example.com' },
            { email: 'a@example.com', pendingEmail: 'b@example.com' },
        )).toBeNull();
        expect(emailChangeNotice(undefined, { email: 'a@example.com' })).toBeNull();
    });

    it('storeEmailState caches the verified email and the pending one for this tab', () => {
        storeEmailState({ email: 'old@example.com', pendingEmail: 'new@example.com' });
        expect(sessionStorage.getItem('email')).toBe('old@example.com');
        expect(sessionStorage.getItem('pendingEmail')).toBe('new@example.com');
        storeEmailState({ pendingEmail: null });
        expect(sessionStorage.getItem('email')).toBe('old@example.com');
        expect(sessionStorage.getItem('pendingEmail')).toBe('');
    });
});

describe('EmployeeDetailPanel — pending email change (Manager)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        sessionStorage.clear();
        mockedApi.get.mockResolvedValue({ data: { isSuccess: true, data: { items: [], totalCount: 0 } } });
    });

    it('keeps the verified email in the profile and shows the pending address with Resend and Cancel', () => {
        renderPanel({ pendingEmail: 'jane.new@example.com' });

        expect(screen.getAllByText('jane.doe@example.com').length).toBeGreaterThan(0);
        expect(screen.getByText('jane.new@example.com')).toBeInTheDocument();
        expect(screen.getByText(/Pending verification/i)).toBeInTheDocument();
        expect(screen.getByText(/Notifications stay on jane\.doe@example\.com/i)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Resend Verification/i })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Cancel Change/i })).toBeInTheDocument();
        // Credentials stay available: the account is still verified on its current email
        expect(screen.getByRole('button', { name: /Resend Credentials/i })).toBeInTheDocument();
    });

    it('shows no pending notice when nothing is pending', () => {
        renderPanel();
        expect(screen.queryByText(/Pending verification/i)).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Cancel Change/i })).not.toBeInTheDocument();
    });

    it('Resend Verification calls admin-resend for the verified account and starts the cooldown', async () => {
        mockedApi.post.mockResolvedValueOnce({ data: { isSuccess: true, message: 'Verification email sent to jane.new@example.com.' } });
        renderPanel({ pendingEmail: 'jane.new@example.com' });

        fireEvent.click(screen.getByRole('button', { name: /Resend Verification/i }));

        await waitFor(() => {
            expect(mockedApi.post).toHaveBeenCalledWith(`/api/email-verification/admin-resend/${USER_ID}`);
        });
        expect(await screen.findByText(/Resend in \d+s/i)).toBeInTheDocument();
        expect(screen.getByText('Verification email sent to jane.new@example.com.')).toBeInTheDocument();
    });

    it('Cancel Change calls DELETE /api/User/{id}/pending-email and clears the pending state', async () => {
        mockedApi.delete.mockResolvedValueOnce({ data: { isSuccess: true, message: 'Email change cancelled. jane.doe@example.com remains the active email address.' } });
        const onEmployeeUpdated = renderPanel({ pendingEmail: 'jane.new@example.com' });

        fireEvent.click(screen.getByRole('button', { name: /Cancel Change/i }));

        await waitFor(() => {
            expect(mockedApi.delete).toHaveBeenCalledWith(`/api/User/${USER_ID}/pending-email`);
        });
        await waitFor(() => expect(screen.queryByText(/Pending verification/i)).not.toBeInTheDocument());
        expect(onEmployeeUpdated).toHaveBeenCalledWith(expect.objectContaining({
            email: 'jane.doe@example.com',
            pendingEmail: null,
        }));
        expect(screen.getByText(/Email change cancelled/i)).toBeInTheDocument();
    });

    it('saving a new email keeps the verified email from the server response and shows the pending state', async () => {
        mockedApi.get.mockImplementation((url: string) => Promise.resolve(
            url.startsWith('/api/User/employee-number/')
                ? { data: { isSuccess: true, data: { ...baseEmployee } } }
                : { data: { isSuccess: true, data: { items: [], totalCount: 0 } } }
        ));
        mockedApi.put.mockResolvedValueOnce({
            data: {
                isSuccess: true,
                message: 'User updated successfully.',
                data: {
                    ...baseEmployee,
                    email: 'jane.doe@example.com',
                    isEmailVerified: true,
                    pendingEmail: 'jane.new@example.com',
                    pendingEmailRequestedAt: '2026-12-10T08:00:00Z',
                },
            },
        });
        const onEmployeeUpdated = renderPanel();

        fireEvent.click(document.querySelector('.ed-inline-edit-btn') as HTMLElement);
        await waitFor(() => expect(mockedApi.get).toHaveBeenCalledWith('/api/Role'));
        await act(async () => { await new Promise(r => setTimeout(r, 0)); });

        fireEvent.change(screen.getByDisplayValue('jane.doe@example.com'), { target: { value: 'jane.new@example.com' } });
        fireEvent.click(screen.getByRole('button', { name: /Save Changes/i }));
        fireEvent.click(await screen.findByRole('button', { name: /Proceed to Password Verification/i }));
        fireEvent.click(await screen.findByRole('button', { name: 'Gate Verify' }));

        await waitFor(() => {
            expect(mockedApi.put).toHaveBeenCalledWith(`/api/User/${USER_ID}`, expect.objectContaining({ email: 'jane.new@example.com' }));
        });
        await waitFor(() => {
            expect(onEmployeeUpdated).toHaveBeenCalledWith(expect.objectContaining({
                email: 'jane.doe@example.com',
                isEmailVerified: true,
                pendingEmail: 'jane.new@example.com',
            }));
        });
        expect(await screen.findByText(
            'Verification email sent to jane.new@example.com. Notifications will remain on jane.doe@example.com until verified.'
        )).toBeInTheDocument();
        expect(screen.getByText(/Pending verification/i)).toBeInTheDocument();
    });
});

describe('PendingEmailNotice — self-service (no Resend)', () => {
    beforeEach(() => vi.clearAllMocks());

    it('offers Cancel only and calls onCancelled after the server cancels', async () => {
        mockedApi.delete.mockResolvedValueOnce({ data: { isSuccess: true, message: 'Email change cancelled.' } });
        const onCancelled = vi.fn();
        render(
            <ToastProvider>
                <PendingEmailNotice userId={USER_ID} pendingEmail="me.new@example.com" currentEmail="me@example.com" onCancelled={onCancelled} />
            </ToastProvider>
        );

        expect(screen.queryByRole('button', { name: /Resend Verification/i })).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: /Cancel Change/i }));

        await waitFor(() => expect(onCancelled).toHaveBeenCalledTimes(1));
        expect(mockedApi.delete).toHaveBeenCalledWith(`/api/User/${USER_ID}/pending-email`);
    });

    it('keeps the notice and shows the server error when cancelling fails', async () => {
        mockedApi.delete.mockRejectedValueOnce({ response: { data: { message: "You don't have permission to perform this action" } } });
        const onCancelled = vi.fn();
        render(
            <ToastProvider>
                <PendingEmailNotice userId={USER_ID} pendingEmail="me.new@example.com" currentEmail="me@example.com" onCancelled={onCancelled} />
            </ToastProvider>
        );

        fireEvent.click(screen.getByRole('button', { name: /Cancel Change/i }));

        expect(await screen.findByText(/don't have permission/i)).toBeInTheDocument();
        expect(onCancelled).not.toHaveBeenCalled();
        expect(screen.getByText('me.new@example.com')).toBeInTheDocument();
    });
});

describe('Email verification page — email change confirmation', () => {
    beforeEach(() => vi.clearAllMocks());

    it('shows the backend email-change message and no credential copy', async () => {
        mockedApi.post.mockResolvedValueOnce({
            data: {
                isSuccess: true,
                data: true,
                message: 'Email change verified. jane.new@example.com is now the email address on your account. Your password has not changed.',
            },
        });

        render(
            <MemoryRouter initialEntries={['/verify-email?token=abc123']}>
                <VerifyEmail />
            </MemoryRouter>
        );

        expect(await screen.findByText(/jane\.new@example\.com is now the email address on your account/i)).toBeInTheDocument();
        expect(screen.getByText('Email Change Verified!')).toBeInTheDocument();
        expect(screen.getByText('Your new email address is now active.')).toBeInTheDocument();
        expect(screen.queryByText(/temporary login credentials/i)).not.toBeInTheDocument();
        expect(screen.getByRole('link', { name: /Continue to Login/i })).toBeInTheDocument();
    });
});
