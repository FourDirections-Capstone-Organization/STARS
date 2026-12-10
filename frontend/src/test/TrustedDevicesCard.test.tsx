import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import TrustedDevicesCard from '../components/TrustedDevicesCard/TrustedDevicesCard';
import api from '../api';
import { authCookieConfig } from '../utils/authCookieConfig';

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

    it('lists devices with the count badge and "Current Device" pill, sending cookies', async () => {
        const getSpy = vi.spyOn(api, 'get').mockResolvedValue(listRes([
            device({ id: 'a', deviceName: 'Chrome on Windows', isCurrentDevice: true }),
            device({ id: 'b', deviceName: 'Safari on iPhone', deviceType: 'Mobile' }),
        ]) as any);

        render(<TrustedDevicesCard />);

        expect(await screen.findByTestId('trusted-devices-count')).toHaveTextContent('2 / 5 trusted devices');
        expect(getSpy).toHaveBeenCalledWith('/api/Auth/trusted-devices', undefined, cookieConfig);
        const items = screen.getAllByTestId('trusted-device-item');
        expect(items).toHaveLength(2);
        expect(within(items[0]).getByTestId('trusted-device-current')).toHaveTextContent('Current Device');
        expect(within(items[1]).queryByTestId('trusted-device-current')).not.toBeInTheDocument();
        expect(screen.getByText('Safari on iPhone')).toBeInTheDocument();
    });

    it('shows the untrusted-browser note only when no listed device is the current one', async () => {
        vi.spyOn(api, 'get').mockResolvedValueOnce(listRes([device({ id: 'a' })]) as any);
        const first = render(<TrustedDevicesCard />);
        const note = await screen.findByTestId('trusted-devices-origin-note');
        expect(note).toHaveTextContent('This browser is not currently in your trusted devices list.');
        expect(note).not.toHaveTextContent('speedex-system.vercel.app');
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

    // Shared-browser cookie jar: one HttpOnly cookie holds a token per account that trusts this browser.
    // The server reads it and rewrites it surgically, so every call must stay same-origin with credentials.
    describe('multi-account cookie jar', () => {
        it('authCookieConfig is same-origin with credentials, so the HttpOnly jar is always sent', () => {
            expect(authCookieConfig).toEqual(cookieConfig);
        });

        it('sends the jar on every list, remove and revoke-all call, including the reloads', async () => {
            const getSpy = vi.spyOn(api, 'get')
                .mockResolvedValueOnce(listRes([device({ id: 'a', isCurrentDevice: true }), device({ id: 'b' })]) as any)
                .mockResolvedValueOnce(listRes([device({ id: 'b' })]) as any)
                .mockResolvedValueOnce(listRes([]) as any);
            const delSpy = vi.spyOn(api, 'delete').mockResolvedValue({ data: { isSuccess: true } } as any);
            const postSpy = vi.spyOn(api, 'post').mockResolvedValue({ data: { isSuccess: true } } as any);

            render(<TrustedDevicesCard />);
            await screen.findByTestId('trusted-device-current');

            fireEvent.click(screen.getAllByRole('button', { name: 'Remove Chrome on Windows' })[0]);
            fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /^Remove$/ }));
            await waitFor(() => expect(screen.getAllByTestId('trusted-device-item')).toHaveLength(1));

            fireEvent.click(screen.getByRole('button', { name: /Revoke All Trusted Devices/i }));
            fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /^Revoke All$/ }));
            expect(await screen.findByTestId('trusted-devices-empty')).toBeInTheDocument();

            expect(delSpy).toHaveBeenCalledTimes(1);
            expect(delSpy.mock.calls[0][1]).toBe(authCookieConfig);
            expect(postSpy).toHaveBeenCalledTimes(1);
            expect(postSpy.mock.calls[0][2]).toBe(authCookieConfig);
            expect(getSpy).toHaveBeenCalledTimes(3);
            for (const call of getSpy.mock.calls) expect(call[2]).toBe(authCookieConfig);
        });

        it('shows "Current Device" for each signed-in account whose token is in the shared jar', async () => {
            // Account A and Account B both trust this browser; each sees the pill on its own row only
            const accountA = [device({ id: 'a-here', isCurrentDevice: true }), device({ id: 'a-laptop', deviceName: 'Edge on Windows' })];
            const accountB = [device({ id: 'b-phone', deviceName: 'Safari on iPhone' }), device({ id: 'b-here', deviceName: 'Edge on Windows', isCurrentDevice: true })];

            for (const devices of [accountA, accountB]) {
                vi.spyOn(api, 'get').mockResolvedValueOnce(listRes(devices) as any);
                const view = render(<TrustedDevicesCard />);
                const pills = await screen.findAllByTestId('trusted-device-current');
                expect(pills).toHaveLength(1);
                const items = screen.getAllByTestId('trusted-device-item');
                const currentIndex = devices.findIndex((d) => d.isCurrentDevice);
                expect(within(items[currentIndex]).getByTestId('trusted-device-current')).toHaveTextContent('Current Device');
                expect(screen.queryByTestId('trusted-devices-origin-note')).not.toBeInTheDocument();
                view.unmount();
            }
        });

        it('keeps the list when another account still trusts this browser after a removal', async () => {
            // The server pruned only this account's selector from the jar; the reload reflects this account only
            vi.spyOn(api, 'get')
                .mockResolvedValueOnce(listRes([device({ id: 'a', isCurrentDevice: true }), device({ id: 'b', deviceName: 'Firefox on Linux' })]) as any)
                .mockResolvedValueOnce(listRes([device({ id: 'b', deviceName: 'Firefox on Linux' })]) as any);
            vi.spyOn(api, 'delete').mockResolvedValue({ data: { isSuccess: true } } as any);

            render(<TrustedDevicesCard />);
            await screen.findByTestId('trusted-device-current');

            fireEvent.click(screen.getByRole('button', { name: 'Remove Chrome on Windows' }));
            fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /^Remove$/ }));

            await waitFor(() => expect(screen.queryByTestId('trusted-device-current')).not.toBeInTheDocument());
            expect(screen.getAllByTestId('trusted-device-item')).toHaveLength(1);
            expect(screen.getByTestId('trusted-devices-origin-note')).toBeInTheDocument();
        });
    });
});
