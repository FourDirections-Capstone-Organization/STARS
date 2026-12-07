import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import TrustedDevicesCard from '../components/TrustedDevicesCard/TrustedDevicesCard';
import api from '../api';

const cookieConfig = { baseURL: '', withCredentials: true };

const device = (over: Record<string, unknown> = {}) => ({
    id: 'dev-1',
    deviceName: 'Chrome on Windows',
    deviceType: 'Desktop',
    browser: 'Chrome',
    operatingSystem: 'Windows',
    ipAddress: '10.0.0.1',
    location: 'Manila, PH',
    createdAt: '2026-12-01T00:00:00Z',
    lastUsedAt: '2026-12-05T00:00:00Z',
    expiresAt: '2026-12-31T00:00:00Z',
    isCurrentDevice: false,
    ...over,
});

const listRes = (devices: unknown[]) => ({
    data: { isSuccess: true, data: { devices, maxTrustedDevices: 5, trustDurationDays: 30 } },
});

describe('TrustedDevicesCard', () => {
    beforeEach(() => { vi.restoreAllMocks(); });
    afterEach(() => { vi.restoreAllMocks(); });

    it('lists devices with the count badge and "This device" pill, sending cookies', async () => {
        const getSpy = vi.spyOn(api, 'get').mockResolvedValue(listRes([
            device({ id: 'a', deviceName: 'Chrome on Windows', isCurrentDevice: true }),
            device({ id: 'b', deviceName: 'Safari on iPhone', deviceType: 'Mobile' }),
        ]) as any);

        render(<TrustedDevicesCard />);

        expect(await screen.findByTestId('trusted-devices-count')).toHaveTextContent('2 / 5 trusted devices');
        expect(getSpy).toHaveBeenCalledWith('/api/Auth/trusted-devices', undefined, cookieConfig);
        const items = screen.getAllByTestId('trusted-device-item');
        expect(items).toHaveLength(2);
        expect(within(items[0]).getByTestId('trusted-device-current')).toHaveTextContent('This device');
        expect(within(items[1]).queryByTestId('trusted-device-current')).not.toBeInTheDocument();
        expect(screen.getByText('Safari on iPhone')).toBeInTheDocument();
    });

    it('shows the origin-scope note only when no listed device is the current one', async () => {
        vi.spyOn(api, 'get').mockResolvedValueOnce(listRes([device({ id: 'a' })]) as any);
        const first = render(<TrustedDevicesCard />);
        expect(await screen.findByTestId('trusted-devices-origin-note')).toHaveTextContent('speedex-system.vercel.app');
        first.unmount();

        vi.spyOn(api, 'get').mockResolvedValueOnce(listRes([device({ id: 'a', isCurrentDevice: true })]) as any);
        render(<TrustedDevicesCard />);
        await screen.findByTestId('trusted-device-current');
        expect(screen.queryByTestId('trusted-devices-origin-note')).not.toBeInTheDocument();
    });

    it('shows the empty state and no revoke-all button when there are no devices', async () => {
        vi.spyOn(api, 'get').mockResolvedValue(listRes([]) as any);

        render(<TrustedDevicesCard />);

        expect(await screen.findByTestId('trusted-devices-empty')).toHaveTextContent('Trust this device for 30 days');
        expect(screen.queryByRole('button', { name: /Revoke All Trusted Devices/i })).not.toBeInTheDocument();
    });

    it('shows an error state when the list cannot be loaded', async () => {
        vi.spyOn(api, 'get').mockRejectedValue(new Error('network'));

        render(<TrustedDevicesCard />);

        expect(await screen.findByTestId('trusted-devices-error')).toBeInTheDocument();
    });

    it('removes a single device only after confirmation, then reloads the list', async () => {
        const getSpy = vi.spyOn(api, 'get')
            .mockResolvedValueOnce(listRes([device({ id: 'a' }), device({ id: 'b', deviceName: 'Firefox on Linux' })]) as any)
            .mockResolvedValueOnce(listRes([device({ id: 'a' })]) as any);
        const delSpy = vi.spyOn(api, 'delete').mockResolvedValue({ data: { isSuccess: true } } as any);

        render(<TrustedDevicesCard />);
        await screen.findAllByTestId('trusted-device-item');

        fireEvent.click(screen.getByRole('button', { name: 'Remove Firefox on Linux' }));
        expect(delSpy).not.toHaveBeenCalled();
        const dialog = await screen.findByRole('dialog');
        fireEvent.click(within(dialog).getByRole('button', { name: /^Remove$/ }));

        await waitFor(() => expect(delSpy).toHaveBeenCalledWith('/api/Auth/trusted-devices/b', cookieConfig));
        await waitFor(() => expect(screen.getAllByTestId('trusted-device-item')).toHaveLength(1));
        expect(getSpy).toHaveBeenCalledTimes(2);
    });

    it('cancelling the confirmation does not call the API', async () => {
        vi.spyOn(api, 'get').mockResolvedValue(listRes([device()]) as any);
        const delSpy = vi.spyOn(api, 'delete').mockResolvedValue({} as any);

        render(<TrustedDevicesCard />);
        await screen.findAllByTestId('trusted-device-item');

        fireEvent.click(screen.getByRole('button', { name: 'Remove Chrome on Windows' }));
        const dialog = await screen.findByRole('dialog');
        fireEvent.click(within(dialog).getByRole('button', { name: /Cancel/i }));

        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(delSpy).not.toHaveBeenCalled();
    });

    it('revokes all devices after confirmation and shows the empty state', async () => {
        vi.spyOn(api, 'get')
            .mockResolvedValueOnce(listRes([device({ id: 'a' }), device({ id: 'b' })]) as any)
            .mockResolvedValueOnce(listRes([]) as any);
        const postSpy = vi.spyOn(api, 'post').mockResolvedValue({ data: { isSuccess: true } } as any);

        render(<TrustedDevicesCard />);
        await screen.findAllByTestId('trusted-device-item');

        fireEvent.click(screen.getByRole('button', { name: /Revoke All Trusted Devices/i }));
        const dialog = await screen.findByRole('dialog');
        fireEvent.click(within(dialog).getByRole('button', { name: /^Revoke All$/ }));

        await waitFor(() => expect(postSpy).toHaveBeenCalledWith('/api/Auth/trusted-devices/revoke-all', undefined, cookieConfig));
        expect(await screen.findByTestId('trusted-devices-empty')).toBeInTheDocument();
    });
});
