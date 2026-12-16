import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import InvoicePdfCard from '../components/FomsFinancialMetrics/InvoicePdfCard';
import api from '../api';

vi.mock('../api', () => ({ default: { get: vi.fn() } }));

describe('InvoicePdfCard (Defect 95)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:http://localhost/real-pdf');
        vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
        (api.get as any).mockResolvedValue({ data: new Blob(['%PDF-1.4'], { type: 'application/pdf' }) });
    });

    it('renders a PDF file card with Preview/Download controls instead of a raw link', () => {
        render(<InvoicePdfCard invoiceNumber="INV-2" documentUrl="/api/foms-integration/endorsements/INV-2/document.pdf" />);

        expect(screen.getByTestId('invoice-pdf-card')).toHaveTextContent('INV-2.pdf');
        expect(screen.getByTestId('invoice-pdf-preview-btn')).toBeInTheDocument();
        expect(screen.getByTestId('invoice-pdf-download-btn')).toBeInTheDocument();
        expect(screen.queryByRole('link')).not.toBeInTheDocument();
    });

    it('previews the real FOMS PDF through the authenticated proxy without the unavailable notice', async () => {
        render(<InvoicePdfCard compact invoiceNumber="INV-2" documentUrl="https://foms.blob.core.windows.net/invoices/INV-2" />);

        fireEvent.click(screen.getByTestId('invoice-pdf-preview-btn'));

        await waitFor(() => expect(screen.getByTitle('Invoice INV-2')).toHaveAttribute('src', 'blob:http://localhost/real-pdf'));
        expect(api.get).toHaveBeenCalledWith(
            '/api/foms-integration/endorsements/INV-2/document.pdf',
            undefined,
            { responseType: 'blob' }
        );
        expect(screen.queryByTestId('invoice-pdf-unavailable-notice')).not.toBeInTheDocument();
    });

    it('shows the unavailable notice with a generated summary only when FOMS cannot be reached', async () => {
        (api.get as any).mockRejectedValue(new Error('502'));
        render(<InvoicePdfCard invoiceNumber="INV-9" documentUrl="/api/foms-integration/endorsements/INV-9/document.pdf" />);

        fireEvent.click(screen.getByTestId('invoice-pdf-preview-btn'));

        await waitFor(() => expect(screen.getByTestId('invoice-pdf-unavailable-notice')).toBeInTheDocument());
    });
});
