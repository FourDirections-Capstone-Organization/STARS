import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, Download, FileSpreadsheet, FileText, Loader2 } from 'lucide-react';
import './ExportDropdown.css';

export interface ExportDropdownProps {
    label?: string;
    disabled?: boolean;
    isExporting?: boolean;
    onExportPdf: () => void | Promise<void>;
    onExportExcel: () => void | Promise<void>;
    pdfTitle?: string;
    pdfDesc?: string;
    excelTitle?: string;
    excelDesc?: string;
    triggerTestId?: string;
    pdfTestId?: string;
    excelTestId?: string;
}

export const ExportDropdown: React.FC<ExportDropdownProps> = ({
    label = 'Export',
    disabled = false,
    isExporting = false,
    onExportPdf,
    onExportExcel,
    pdfTitle = 'PDF Report',
    pdfDesc = 'Formatted printable document',
    excelTitle = 'Excel Spreadsheet',
    excelDesc = 'Structured workbook for Excel',
    triggerTestId,
    pdfTestId,
    excelTestId,
}) => {
    const [open, setOpen] = useState(false);
    const wrapperRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!open) return;
        const handleClickOutside = (e: MouseEvent) => {
            if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
                setOpen(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, [open]);

    return (
        <div className="stars-export-wrapper" ref={wrapperRef}>
            <button
                type="button"
                className="stars-export-btn"
                onClick={() => setOpen(v => !v)}
                disabled={disabled || isExporting}
                data-testid={triggerTestId}
                aria-expanded={open}
                aria-haspopup="menu"
            >
                {isExporting ? <Loader2 size={14} className="stars-export-spin" /> : <Download size={14} />}
                <span>{isExporting ? 'Exporting...' : label}</span>
                <ChevronDown
                    size={13}
                    style={{
                        transform: open ? 'rotate(180deg)' : 'none',
                        transition: 'transform 0.15s ease',
                    }}
                />
            </button>

            {open && (
                <div className="stars-export-dropdown" role="menu">
                    <button
                        type="button"
                        className="stars-export-item"
                        role="menuitem"
                        data-testid={pdfTestId}
                        disabled={isExporting}
                        onClick={() => {
                            setOpen(false);
                            onExportPdf();
                        }}
                    >
                        <div className="stars-export-icon-box pdf">
                            <FileText size={15} />
                        </div>
                        <div className="stars-export-text">
                            <span className="stars-export-title">{pdfTitle}</span>
                            <span className="stars-export-desc">{pdfDesc}</span>
                        </div>
                    </button>

                    <button
                        type="button"
                        className="stars-export-item"
                        role="menuitem"
                        data-testid={excelTestId}
                        disabled={isExporting}
                        onClick={() => {
                            setOpen(false);
                            onExportExcel();
                        }}
                    >
                        <div className="stars-export-icon-box excel">
                            <FileSpreadsheet size={15} />
                        </div>
                        <div className="stars-export-text">
                            <span className="stars-export-title">{excelTitle}</span>
                            <span className="stars-export-desc">{excelDesc}</span>
                        </div>
                    </button>
                </div>
            )}
        </div>
    );
};

export default ExportDropdown;
