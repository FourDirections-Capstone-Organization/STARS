import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, Download, Eye, FileText, Loader2, X } from 'lucide-react';
import {
    resolveEndorsementInvoicePdf,
    type EndorsementInvoiceDetails,
    type ResolvedInvoicePdf,
} from '../../utils/invoicePdfFallback';

interface InvoicePdfCardProps {
    invoiceNumber: string;
    documentUrl?: string;
    /** Optional extra invoice fields used only for the generated fallback summary PDF. */
    details?: Partial<EndorsementInvoiceDetails>;
    /** Compact inline buttons for table cells / headers instead of the full file card. */
    compact?: boolean;
}

const btn = (primary: boolean): React.CSSProperties => ({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    padding: '3px 8px',
    fontSize: 11.5,
    fontWeight: 600,
    borderRadius: 6,
    border: `1px solid ${primary ? '#00A99D' : '#cbd5e1'}`,
    background: primary ? '#00A99D' : '#f8fafc',
    color: primary ? '#ffffff' : '#0369a1',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
});

/** Invoice PDF file card: inline Preview modal + Download, backed by the authenticated STARS proxy (Defect #95). */
export default function InvoicePdfCard({ invoiceNumber, documentUrl, details, compact }: InvoicePdfCardProps) {
    const [pdf, setPdf] = useState<ResolvedInvoicePdf | null>(null);
    const [loading, setLoading] = useState(false);
    const [open, setOpen] = useState(false);
    const pdfRef = useRef<ResolvedInvoicePdf | null>(null);

    // A different invoice means the cached blob no longer applies.
    useEffect(() => {
        return () => {
            if (pdfRef.current) URL.revokeObjectURL(pdfRef.current.blobUrl);
            pdfRef.current = null;
            setPdf(null);
        };
    }, [invoiceNumber, documentUrl]);

    const ensurePdf = useCallback(async (): Promise<ResolvedInvoicePdf> => {
        if (pdfRef.current) return pdfRef.current;
        setLoading(true);
        try {
            const resolved = await resolveEndorsementInvoicePdf({
                invoiceNumber,
                amount: '',
                clientName: '',
                billingDate: '',
                dueDate: '',
                paymentTerms: '',
                contactPerson: '',
                contactNumber: '',
                email: '',
                address: '',
                remarks: '',
                documentUrl: documentUrl || '',
                ...details,
            });
            pdfRef.current = resolved;
            setPdf(resolved);
            return resolved;
        } finally {
            setLoading(false);
        }
    }, [invoiceNumber, documentUrl, details]);

    const handlePreview = async () => {
        setOpen(true);
        try { await ensurePdf(); } catch { setOpen(false); }
    };

    const handleDownload = async () => {
        try {
            const resolved = await ensurePdf();
            const link = document.createElement('a');
            link.href = resolved.blobUrl;
            link.download = resolved.filename;
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
        } catch {
            // Resolver never throws for network errors (it falls back); nothing further to do.
        }
    };

    const fileName = `${invoiceNumber || 'Invoice'}.pdf`;

    const actions = (
        <span style={{ display: 'inline-flex', alignItems: 'center', flexWrap: 'wrap', gap: 6, flexShrink: 0 }}>
            <button type="button" data-testid="invoice-pdf-preview-btn" onClick={() => { void handlePreview(); }} disabled={loading} style={btn(false)}>
                {loading ? <Loader2 size={12} className="spin" /> : <Eye size={12} />} Preview
            </button>
            <button type="button" data-testid="invoice-pdf-download-btn" onClick={() => { void handleDownload(); }} disabled={loading} style={btn(true)}>
                <Download size={12} /> Download
            </button>
        </span>
    );

    return (
        <>
            {compact ? (
                // Defect #97: a block-level, wrapping row below the cell content, so the buttons never spill into the next column.
                <div data-testid="invoice-pdf-card" style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginTop: 6, maxWidth: '100%' }}>
                    <FileText size={11} color="#00A99D" style={{ flexShrink: 0 }} />
                    {actions}
                </div>
            ) : (
                <div
                    data-testid="invoice-pdf-card"
                    style={{
                        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
                        padding: '7px 10px', borderRadius: 8, border: '1px solid #cbd5e1', background: '#ffffff', minHeight: 38,
                    }}
                >
                    <span style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                        <FileText size={15} color="#00A99D" style={{ flexShrink: 0 }} />
                        <span style={{ fontSize: 12.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{fileName}</span>
                        <span style={{ fontSize: 10, fontWeight: 700, padding: '1px 6px', borderRadius: 4, background: '#fee2e2', color: '#b91c1c', flexShrink: 0 }}>PDF</span>
                    </span>
                    {actions}
                </div>
            )}

            {open && createPortal(
                <div
                    data-testid="invoice-pdf-modal"
                    role="dialog"
                    aria-label="Invoice PDF preview"
                    onClick={() => setOpen(false)}
                    style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.55)', zIndex: 10050, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
                >
                    <div
                        onClick={(e) => e.stopPropagation()}
                        style={{ width: 'min(900px, 100%)', height: 'min(88vh, 100%)', background: '#fff', borderRadius: 10, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}
                    >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 14px', borderBottom: '1px solid #e2e8f0' }}>
                            <span style={{ fontSize: 13, fontWeight: 700 }}>Invoice PDF — {invoiceNumber || 'Invoice Document'}</span>
                            <button type="button" onClick={() => setOpen(false)} aria-label="Close PDF preview" style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: '#64748b' }}>
                                <X size={16} />
                            </button>
                        </div>
                        {pdf?.notice && (
                            <div data-testid="invoice-pdf-unavailable-notice" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 14px', background: '#fffbeb', borderBottom: '1px solid #fde68a', color: '#92400e', fontSize: 12, fontWeight: 500 }}>
                                <AlertCircle size={14} style={{ flexShrink: 0, color: '#d97706' }} />
                                <span>{pdf.notice}</span>
                            </div>
                        )}
                        {loading || !pdf ? (
                            <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, color: '#64748b', fontSize: 13 }}>
                                <Loader2 size={16} className="spin" /> Loading invoice PDF…
                            </div>
                        ) : (
                            <iframe title={`Invoice ${invoiceNumber}`} src={pdf.blobUrl} style={{ flex: 1, width: '100%', border: 'none' }} />
                        )}
                    </div>
                </div>,
                document.body
            )}
        </>
    );
}
