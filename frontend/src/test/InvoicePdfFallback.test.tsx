import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
    INVOICE_PDF_UNAVAILABLE_NOTICE,
    resolveEndorsementInvoicePdf,
    type EndorsementInvoiceDetails,
} from '../utils/invoicePdfFallback';

const sampleDetails: EndorsementInvoiceDetails = {
    invoiceNumber: 'INV-2026-6113',
    amount: '₱109,180.00',
    clientName: 'Bayanihan Freight Distributors Inc.',
    billingDate: '2026-11-22',
    dueDate: '2026-12-22',
    paymentTerms: '30 days upon receipt',
    contactPerson: 'Roberto Villanueva',
    contactNumber: '0917-512-8841',
    email: 'billing@bayanihanfreight.com',
    address: '123 Logistics Ave, Pasay City',
    remarks: 'Deliver to finance receiving desk',
    documentUrl: 'https://fomsstorage.blob.core.windows.net/invoices/INV-2026-6113.pdf',
};

describe('resolveEndorsementInvoicePdf', () => {
    beforeEach(() => {
        vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:http://localhost/mock-pdf');
    });

    it('falls back to a generated summary PDF with a clean notice when FOMS Azure Blob returns 404 XML', async () => {
        const mockFetch = vi.fn().mockResolvedValue({
            ok: false,
            status: 404,
            headers: new Headers({ 'content-type': 'application/xml' }),
            blob: vi.fn(),
        });

        const result = await resolveEndorsementInvoicePdf(sampleDetails, mockFetch as unknown as typeof fetch);

        expect(mockFetch).toHaveBeenCalledWith(sampleDetails.documentUrl);
        expect(result.source).toBe('fallback');
        expect(result.filename).toBe('INV-2026-6113.pdf');
        expect(result.blobUrl).toBe('blob:http://localhost/mock-pdf');
        expect(result.notice).toBe(INVOICE_PDF_UNAVAILABLE_NOTICE);
    });

    it('falls back to a generated summary PDF when fetch throws a network/CORS error', async () => {
        const mockFetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));

        const result = await resolveEndorsementInvoicePdf(sampleDetails, mockFetch as unknown as typeof fetch);

        expect(result.source).toBe('fallback');
        expect(result.notice).toBe(INVOICE_PDF_UNAVAILABLE_NOTICE);
        expect(result.filename).toBe('INV-2026-6113.pdf');
    });

    it('falls back when remote response is 200 OK but content-type is XML/HTML instead of PDF', async () => {
        const mockFetch = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'application/xml' }),
            blob: vi.fn(),
        });

        const result = await resolveEndorsementInvoicePdf(sampleDetails, mockFetch as unknown as typeof fetch);

        expect(result.source).toBe('fallback');
        expect(result.notice).toBe(INVOICE_PDF_UNAVAILABLE_NOTICE);
    });

    it('uses the remote PDF directly with no unavailable notice when FOMS storage returns a valid PDF', async () => {
        const remoteBlob = new Blob(['%PDF-1.4'], { type: 'application/pdf' });
        const mockFetch = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'application/pdf' }),
            blob: vi.fn().mockResolvedValue(remoteBlob),
        });

        const result = await resolveEndorsementInvoicePdf(sampleDetails, mockFetch as unknown as typeof fetch);

        expect(result.source).toBe('remote');
        expect(result.notice).toBeUndefined();
        expect(result.filename).toBe('INV-2026-6113.pdf');
        expect(result.blobUrl).toBe('blob:http://localhost/mock-pdf');
    });
});
