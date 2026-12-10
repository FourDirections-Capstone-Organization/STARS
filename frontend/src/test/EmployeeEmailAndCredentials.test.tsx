import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import EmployeeDetailPanel from '../Pages/SystemAdmin_Dashboard/EmployeeDetailPanel/EmployeeDetailPanel';
import VerifyEmail from '../Pages/email_verification_page/email_verification_page';
import api from '../api';
import { ToastProvider } from '../components/Toast/Toast';

vi.mock('../api', () => ({
    default: {
        get: vi.fn(),
        post: vi.fn(),
        patch: vi.fn(),
        put: vi.fn(),
    },
}));

const mockedApi = api as unknown as {
    get: ReturnType<typeof vi.fn>;
    post: ReturnType<typeof vi.fn>;
    patch: ReturnType<typeof vi.fn>;
    put: ReturnType<typeof vi.fn>;
};

const baseEmployee = {
    id: '11111111-1111-1111-1111-111111111111',
    employeeNumber: 'EMP-001',
    employeeName: 'Jane Doe',
    firstName: 'Jane',
    lastName: 'Doe',
    contactNumber: '09171234567',
    role: '1',
    accountStatus: 'Active',
    email: 'jane.doe@example.com',
    isEmailVerified: true,
};

function renderPanel(employeeOverrides: Partial<typeof baseEmployee> = {}, onEmployeeUpdated = vi.fn()) {
    const employee = { ...baseEmployee, ...employeeOverrides };
    return render(
        <ToastProvider>
            <EmployeeDetailPanel
                employee={employee}
                onClose={vi.fn()}
                onEmployeeUpdated={onEmployeeUpdated}
            />
        </ToastProvider>
    );
}

describe('EmployeeDetailPanel — Resend Credentials & Temporary Email Change', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        sessionStorage.clear();
        mockedApi.get.mockResolvedValue({ data: { isSuccess: true, data: { items: [], totalCount: 0 } } });
    });

    it('opens confirmation modal on Resend Credentials and calls POST /api/User/{id}/resend-credentials', async () => {
        mockedApi.post.mockResolvedValueOnce({
            data: { isSuccess: true, message: 'Temporary login credentials sent.' },
        });

        renderPanel();

        const resendBtn = screen.getByRole('button', { name: /Resend Credentials/i });
        fireEvent.click(resendBtn);

        expect(screen.getByText('Resend Temporary Login Credentials')).toBeInTheDocument();
        expect(screen.getByText(/expires in 24 hours/i)).toBeInTheDocument();
        expect(screen.getByText(/active sessions for this user will be revoked/i)).toBeInTheDocument();
        const confirmBtn = screen.getByRole('button', { name: 'Send Credentials' });
        fireEvent.click(confirmBtn);

        await waitFor(() => {
            expect(mockedApi.post).toHaveBeenCalledWith(
                '/api/User/11111111-1111-1111-1111-111111111111/resend-credentials'
            );
        });

        await waitFor(() => {
            expect(screen.getByText(/Credentials in \d+s/i)).toBeInTheDocument();
        });
    });

    it('hides Resend Credentials for unverified accounts (credentials are sent automatically on verification)', () => {
        renderPanel({ isEmailVerified: false });
        expect(screen.queryByRole('button', { name: /Resend Credentials/i })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Send Verification/i })).toBeInTheDocument();
        expect(mockedApi.post).not.toHaveBeenCalled();
    });

    it('hides Change Email (Temp) for unverified accounts', () => {
        renderPanel({ isEmailVerified: false });
        expect(screen.queryByRole('button', { name: /Change Email \(Temp\)/i })).not.toBeInTheDocument();
    });

    it('shows Change Email (Temp) for verified accounts, submits PATCH /api/User/{id}/temp-change-email, and updates email', async () => {
        const onUpdated = vi.fn();
        mockedApi.patch.mockResolvedValueOnce({
            data: { isSuccess: true, message: 'Email updated.' },
        });

        renderPanel({ isEmailVerified: true }, onUpdated);

        const tempBtn = screen.getByRole('button', { name: /Change Email \(Temp\)/i });
        fireEvent.click(tempBtn);

        const input = screen.getByPlaceholderText('e.g. test-archived-001@example.com');
        fireEvent.change(input, { target: { value: 'test-archived-001@example.com' } });

        const submitBtn = screen.getByRole('button', { name: 'Update Email' });
        fireEvent.click(submitBtn);

        await waitFor(() => {
            expect(mockedApi.patch).toHaveBeenCalledWith(
                '/api/User/11111111-1111-1111-1111-111111111111/temp-change-email',
                { newEmail: 'test-archived-001@example.com' }
            );
        });

        await waitFor(() => {
            expect(onUpdated).toHaveBeenCalledWith(
                expect.objectContaining({ email: 'test-archived-001@example.com' })
            );
        });
    });

    it('hides Send Verification button for already-verified accounts', () => {
        renderPanel({ isEmailVerified: true });
        expect(screen.queryByRole('button', { name: /Send Verification/i })).not.toBeInTheDocument();
    });

    it('shows Send Verification for unverified accounts and calls POST /api/email-verification/admin-resend/{id}', async () => {
        mockedApi.post.mockResolvedValueOnce({
            data: { isSuccess: true, message: 'Verification email sent to jane.doe@example.com.' },
        });

        renderPanel({ isEmailVerified: false });

        const sendBtn = screen.getByRole('button', { name: /Send Verification/i });
        fireEvent.click(sendBtn);

        await waitFor(() => {
            expect(mockedApi.post).toHaveBeenCalledWith(
                '/api/email-verification/admin-resend/11111111-1111-1111-1111-111111111111'
            );
        });

        await waitFor(() => {
            expect(screen.getByText(/Resend in \d+s/i)).toBeInTheDocument();
        });
    });

    it('shows error toast and does not start cooldown when admin-resend fails (e.g. SMTP not configured)', async () => {
        mockedApi.post.mockRejectedValueOnce({
            response: { data: { isSuccess: false, message: 'SMTP is not configured, so the verification email could not be delivered.' } },
        });

        renderPanel({ isEmailVerified: false });

        const sendBtn = screen.getByRole('button', { name: /Send Verification/i });
        fireEvent.click(sendBtn);

        await waitFor(() => {
            expect(screen.getByText(/SMTP is not configured/i)).toBeInTheDocument();
        });
        expect(screen.queryByText(/Resend in \d+s/i)).not.toBeInTheDocument();
    });
});

describe('Email verification page — verify-first credential delivery copy', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    function renderVerifyPage() {
        return render(
            <MemoryRouter initialEntries={['/verify-email?token=abc123']}>
                <VerifyEmail />
            </MemoryRouter>
        );
    }

    it('tells a newly verified employee that temporary login credentials were sent', async () => {
        mockedApi.post.mockResolvedValueOnce({
            data: { isSuccess: true, data: true, message: 'Account verified successfully. Your login credentials have been sent to your email.' },
        });

        renderVerifyPage();

        await waitFor(() => {
            expect(screen.getByText(/temporary login credentials have been sent to your inbox/i)).toBeInTheDocument();
        });
        expect(screen.getByText(/expires in 24 hours/i)).toBeInTheDocument();
        expect(mockedApi.post).toHaveBeenCalledWith('/api/email-verification/verify', { token: 'abc123' });
    });

    it('shows the standard confirmation when re-verifying an onboarded user (no credentials sent)', async () => {
        mockedApi.post.mockResolvedValueOnce({
            data: { isSuccess: true, data: true, message: 'Account verified successfully. You may now log in.' },
        });

        renderVerifyPage();

        await waitFor(() => {
            expect(screen.getByText('Your email address has been confirmed. You may now sign in.')).toBeInTheDocument();
        });
        expect(screen.queryByText(/temporary login credentials/i)).not.toBeInTheDocument();
    });
});
