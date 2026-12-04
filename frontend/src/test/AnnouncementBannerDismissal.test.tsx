import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import AnnouncementBanner from '../components/AnnouncementsTab/AnnouncementBanner';
import { clearAuthStorage } from '../components/Auth/authRedirect';
import api from '../api';

vi.mock('../api', () => ({
    default: {
        get: vi.fn(),
        post: vi.fn(),
    },
}));

const makeFakeJwt = (userId: string) => {
    const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const payload = btoa(JSON.stringify({ sub: userId }));
    return `${header}.${payload}.sig`;
};

const sampleAnnouncements = [
    {
        id: 'ann-1',
        title: 'Urgent Notice',
        content: 'Important update for everyone.',
        effectiveDate: '2026-01-01T00:00:00Z',
        priority: 'Urgent',
        isPublic: true,
        createdByName: 'Manager',
        createdByRole: 'Manager',
        createdAt: '2026-01-01T00:00:00Z',
        isArchived: false,
        isAcknowledged: false,
        acknowledgmentCount: 0,
    },
    {
        id: 'ann-2',
        title: 'Already Acknowledged',
        content: 'Should not appear in banner.',
        effectiveDate: '2026-01-01T00:00:00Z',
        priority: 'Normal',
        isPublic: true,
        createdByName: 'Manager',
        createdByRole: 'Manager',
        createdAt: '2026-01-01T00:00:00Z',
        isArchived: false,
        isAcknowledged: true,
        acknowledgmentCount: 1,
    },
];

describe('AnnouncementBanner dismissal and spacing', () => {
    beforeEach(() => {
        localStorage.clear();
        localStorage.setItem('authToken', makeFakeJwt('user-123'));
        localStorage.setItem('refreshToken', 'refresh-123');
        localStorage.setItem('employeeId', 'EMP-123');
        vi.mocked(api.get).mockResolvedValue({
            data: { isSuccess: true, data: sampleAnnouncements },
        } as any);
    });

    afterEach(() => {
        vi.clearAllMocks();
    });

    it('excludes already acknowledged announcements and keeps dismissed announcements hidden after clearAuthStorage()', async () => {
        const { unmount } = render(<AnnouncementBanner variant="strip" />);

        await waitFor(() => {
            expect(screen.getByText('Urgent Notice')).toBeInTheDocument();
        });
        expect(screen.queryByText('Already Acknowledged')).not.toBeInTheDocument();

        const dismissBtn = screen.getByRole('button', { name: /mark announcement as read and remove/i });
        fireEvent.click(dismissBtn);

        await waitFor(() => {
            expect(screen.queryByText('Urgent Notice')).not.toBeInTheDocument();
        });
        unmount();

        // Simulate logout / session timeout / token expiry cleanup and subsequent re-login
        clearAuthStorage();
        expect(localStorage.getItem('authToken')).toBeNull();
        expect(localStorage.getItem('refreshToken')).toBeNull();

        localStorage.setItem('authToken', makeFakeJwt('user-123'));
        localStorage.setItem('refreshToken', 'refresh-456');
        localStorage.setItem('employeeId', 'EMP-123');

        render(<AnnouncementBanner variant="strip" />);

        await waitFor(() => {
            expect(api.get).toHaveBeenCalledTimes(2);
        });
        expect(screen.queryByText('Urgent Notice')).not.toBeInTheDocument();
    });

    it('applies top padding and reduced bottom margin on the strip banner', async () => {
        const { container } = render(<AnnouncementBanner variant="strip" />);

        await waitFor(() => {
            expect(screen.getByText('Urgent Notice')).toBeInTheDocument();
        });

        const wrapper = container.firstElementChild as HTMLElement;
        expect(wrapper.style.paddingTop).toBe('16px');
        expect(wrapper.style.marginBottom).toBe('-8px');
    });
});
