import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import AuthenticatorSetupCard, { formatSetupKey } from '../components/AuthenticatorSetupCard/AuthenticatorSetupCard';
import api from '../api';

vi.mock('qrcode', () => ({
    default: { toDataURL: vi.fn().mockResolvedValue('data:image/png;base64,QR') },
}));

const setupData = {
    manualEntryKey: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
    otpauthUri: 'otpauth://totp/Speedex%20STARS:kim@speedex.com?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Speedex%20STARS',
    issuer: 'Speedex STARS',
    accountName: 'kim@speedex.com',
    digits: 6,
    periodSeconds: 30,
};

const statusRes = (isEnabled: boolean) => ({
    data: { isSuccess: true, data: { isEnabled, enrolledAt: isEnabled ? '2026-01-05T00:00:00Z' : null, issuer: 'Speedex STARS' } },
});

describe('AuthenticatorSetupCard', () => {
    beforeEach(() => { vi.restoreAllMocks(); });
    afterEach(() => { vi.restoreAllMocks(); });

    it('formats the manual key in 4-character groups', () => {
        expect(formatSetupKey('JBSWY3DPEHPK')).toBe('JBSW Y3DP EHPK');
    });

    it('loads status and shows Not Configured with a setup button', async () => {
        vi.spyOn(api, 'get').mockResolvedValueOnce(statusRes(false) as any);
        render(<AuthenticatorSetupCard />);

        expect(await screen.findByTestId('authenticator-status-badge')).toHaveTextContent('Not Configured');
        expect(screen.getByRole('button', { name: /Set Up Authenticator App/i })).toBeInTheDocument();
    });

    it('requires the password, renders QR + manual key, and activates after a valid code', async () => {
        vi.spyOn(api, 'get')
            .mockResolvedValueOnce(statusRes(false) as any)
            .mockResolvedValueOnce(statusRes(true) as any);
        const postSpy = vi.spyOn(api, 'post')
            .mockResolvedValueOnce({ data: { isSuccess: true, data: setupData } } as any)
            .mockResolvedValueOnce({ data: { isSuccess: true } } as any);

        render(<AuthenticatorSetupCard />);
        fireEvent.click(await screen.findByRole('button', { name: /Set Up Authenticator App/i }));
        fireEvent.change(screen.getByLabelText(/Current Password/i), { target: { value: 'Secret123!' } });
        fireEvent.click(screen.getByRole('button', { name: /Continue/i }));

        expect(await screen.findByAltText(/Authenticator app QR code/i)).toHaveAttribute('src', 'data:image/png;base64,QR');
        expect(postSpy).toHaveBeenCalledWith('/api/Auth/mfa/totp/setup', { currentPassword: 'Secret123!' });
        expect(screen.getByTestId('authenticator-manual-key')).toHaveTextContent('JBSW Y3DP EHPK 3PXP');
        expect(screen.getByText('kim@speedex.com')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Verify & Activate/i })).toBeDisabled();

        fireEvent.change(screen.getByLabelText(/Verification Code/i), { target: { value: '12a345-6' } });
        expect(screen.getByLabelText(/Verification Code/i)).toHaveValue('123456');
        fireEvent.click(screen.getByRole('button', { name: /Verify & Activate/i }));

        await waitFor(() => expect(postSpy).toHaveBeenCalledWith('/api/Auth/mfa/totp/confirm', { code: '123456' }));
        expect(await screen.findByText('Enabled')).toBeInTheDocument();
        // Secret and QR are wiped from the UI once activated
        expect(screen.queryByTestId('authenticator-manual-key')).not.toBeInTheDocument();
        expect(screen.queryByAltText(/Authenticator app QR code/i)).not.toBeInTheDocument();
    });

    it('shows the server error for a wrong password and stays on the password step', async () => {
        vi.spyOn(api, 'get').mockResolvedValueOnce(statusRes(false) as any);
        vi.spyOn(api, 'post').mockRejectedValueOnce({
            response: { status: 400, data: { isSuccess: false, message: 'Current password is incorrect.' } },
        });

        render(<AuthenticatorSetupCard />);
        fireEvent.click(await screen.findByRole('button', { name: /Set Up Authenticator App/i }));
        fireEvent.change(screen.getByLabelText(/Current Password/i), { target: { value: 'wrong' } });
        fireEvent.click(screen.getByRole('button', { name: /Continue/i }));

        expect(await screen.findByRole('alert')).toHaveTextContent('Current password is incorrect.');
        expect(screen.queryByAltText(/Authenticator app QR code/i)).not.toBeInTheDocument();
    });

    it('cancelling mid-setup discards the secret and keeps TOTP disabled', async () => {
        vi.spyOn(api, 'get').mockResolvedValueOnce(statusRes(false) as any);
        vi.spyOn(api, 'post').mockResolvedValueOnce({ data: { isSuccess: true, data: setupData } } as any);

        render(<AuthenticatorSetupCard />);
        fireEvent.click(await screen.findByRole('button', { name: /Set Up Authenticator App/i }));
        fireEvent.change(screen.getByLabelText(/Current Password/i), { target: { value: 'Secret123!' } });
        fireEvent.click(screen.getByRole('button', { name: /Continue/i }));
        await screen.findByTestId('authenticator-manual-key');

        fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));

        expect(screen.queryByTestId('authenticator-manual-key')).not.toBeInTheDocument();
        expect(screen.getByTestId('authenticator-status-badge')).toHaveTextContent('Not Configured');
    });

    it('disable flow sends password + code and returns to Not Configured', async () => {
        vi.spyOn(api, 'get')
            .mockResolvedValueOnce(statusRes(true) as any)
            .mockResolvedValueOnce(statusRes(false) as any);
        const postSpy = vi.spyOn(api, 'post').mockResolvedValueOnce({ data: { isSuccess: true } } as any);

        render(<AuthenticatorSetupCard />);
        expect(await screen.findByText('Enabled')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: /^Disable$/i }));
        fireEvent.change(screen.getByLabelText(/Current Password/i), { target: { value: 'Secret123!' } });
        fireEvent.change(screen.getByLabelText(/Authenticator Code/i), { target: { value: '654321' } });
        fireEvent.click(screen.getByRole('button', { name: /Disable Authenticator App/i }));

        await waitFor(() => expect(postSpy).toHaveBeenCalledWith('/api/Auth/mfa/totp/disable', {
            currentPassword: 'Secret123!',
            code: '654321',
        }));
        expect(await screen.findByText('Not Configured')).toBeInTheDocument();
    });
});
