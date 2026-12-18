import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { EmailNotificationOptInModal, EmailNotificationPreferenceCard } from '../components/EmailNotificationPreference/EmailNotificationPreference';
import api from '../api';

const mockToastSuccess = vi.fn();
const mockToastError = vi.fn();

const authStorage: Record<string, string> = {};

vi.mock('../api', () => ({
    default: {
        get: vi.fn(),
        patch: vi.fn(),
    },
}));

vi.mock('../components/Toast/Toast', () => ({
    useToast: () => ({
        success: mockToastSuccess,
        error: mockToastError,
        warning: vi.fn(),
        info: vi.fn(),
    }),
}));

vi.mock('../components/Auth/authRedirect', () => ({
    getTabAuthItem: (key: string) => authStorage[key] ?? null,
    setTabAuthItem: (key: string, value: string) => { authStorage[key] = value; },
}));

describe('EmailNotificationPreference', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        Object.keys(authStorage).forEach(k => delete authStorage[k]);
    });

    it('shows opt-in modal when user has not been prompted and enables notifications on Yes', async () => {
        vi.mocked(api.get).mockResolvedValueOnce({
            data: { isSuccess: true, data: { emailNotificationsEnabled: false, emailNotificationsPrompted: false } },
        } as any);
        vi.mocked(api.patch).mockResolvedValueOnce({ data: { isSuccess: true } } as any);

        render(<EmailNotificationOptInModal />);

        await waitFor(() => {
            expect(screen.getByRole('dialog')).toBeInTheDocument();
        });

        fireEvent.click(screen.getByRole('button', { name: /yes, enable/i }));

        await waitFor(() => {
            expect(api.patch).toHaveBeenCalledWith('/api/Profile/email-notifications', { emailNotificationsEnabled: true });
        });
        expect(mockToastSuccess).toHaveBeenCalledWith('Email notifications enabled.');
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('keeps notifications off when user clicks No, Keep Off', async () => {
        vi.mocked(api.get).mockResolvedValueOnce({
            data: { isSuccess: true, data: { emailNotificationsEnabled: false, emailNotificationsPrompted: false } },
        } as any);
        vi.mocked(api.patch).mockResolvedValueOnce({ data: { isSuccess: true } } as any);

        render(<EmailNotificationOptInModal />);

        await waitFor(() => {
            expect(screen.getByRole('dialog')).toBeInTheDocument();
        });

        fireEvent.click(screen.getByRole('button', { name: /no, keep off/i }));

        await waitFor(() => {
            expect(api.patch).toHaveBeenCalledWith('/api/Profile/email-notifications', { emailNotificationsEnabled: false });
        });
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('renders toggle card and updates preference when switched', async () => {
        vi.mocked(api.get).mockResolvedValueOnce({
            data: { isSuccess: true, data: { emailNotificationsEnabled: false, emailNotificationsPrompted: true } },
        } as any);
        vi.mocked(api.patch).mockResolvedValueOnce({ data: { isSuccess: true } } as any);

        render(<EmailNotificationPreferenceCard />);

        const toggle = screen.getByRole('switch', { name: /email notifications/i });
        await waitFor(() => {
            expect(toggle).not.toBeDisabled();
        });
        expect(toggle).toHaveAttribute('aria-checked', 'false');

        fireEvent.click(toggle);

        await waitFor(() => {
            expect(api.patch).toHaveBeenCalledWith('/api/Profile/email-notifications', { emailNotificationsEnabled: true });
        });
        expect(toggle).toHaveAttribute('aria-checked', 'true');
        expect(mockToastSuccess).toHaveBeenCalledWith('Email notifications enabled.');
    });
});
