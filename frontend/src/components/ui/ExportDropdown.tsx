import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, Download, FileCode, FileSpreadsheet, FileText, Loader2 } from 'lucide-react';
import './ExportDropdown.css';

export interface ExportDropdownExtraItem {
    key: string;
    title: string;
    desc: string;
    onClick: () => void | Promise<void>;
    iconVariant?: 'pdf' | 'excel' | 'csv';
    testId?: string;
}

export interface ExportDropdownProps {
    label?: string;
    disabled?: boolean;
    isExporting?: boolean;
    onExportPdf?: () => void | Promise<void>;
    onExportExcel?: () => void | Promise<void>;
    onExportCsv?: () => void | Promise<void>;
    pdfTitle?: string;
    pdfDesc?: string;
    excelTitle?: string;
    excelDesc?: string;
    csvTitle?: string;
    csvDesc?: string;
    extraItems?: ExportDropdownExtraItem[];
    triggerTestId?: string;
    pdfTestId?: string;
    excelTestId?: string;
    csvTestId?: string;
}

export const ExportDropdown: React.FC<ExportDropdownProps> = ({
    label = 'Export',
    disabled = false,
    isExporting = false,
    onExportPdf,
    onExportExcel,
    onExportCsv,
    pdfTitle = 'PDF Report',
    pdfDesc = 'Formatted printable document',
    excelTitle = 'Excel Spreadsheet',
    excelDesc = 'Structured workbook for Excel',
    csvTitle = 'CSV File',
    csvDesc = 'Comma-separated raw data',
    extraItems = [],
    triggerTestId,
    pdfTestId,
    excelTestId,
    csvTestId,
}) => {
    const [open, setOpen] = useState(false);
    const [alignLeft, setAlignLeft] = useState(false);
    const wrapperRef = useRef<HTMLDivElement>(null);

    const handleToggle = () => {
        setOpen(prev => {
            const next = !prev;
            if (next && wrapperRef.current && typeof window !== 'undefined') {
                const rect = wrapperRef.current.getBoundingClientRect();
                const menuWidth = 260;
                // If aligning right (right: 0) would overflow the left viewport edge, align to left edge instead
                setAlignLeft(rect.right < menuWidth && window.innerWidth - rect.left >= rect.right);
            }
            return next;
        });
    };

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
                onClick={handleToggle}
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
                <div className={`stars-export-dropdown${alignLeft ? ' stars-export-dropdown--left' : ''}`} role="menu">
                    {onExportPdf && (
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
                    )}

                    {onExportExcel && (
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
                    )}

                    {onExportCsv && (
                        <button
                            type="button"
                            className="stars-export-item"
                            role="menuitem"
                            data-testid={csvTestId}
                            disabled={isExporting}
                            onClick={() => {
                                setOpen(false);
                                onExportCsv();
                            }}
                        >
                            <div className="stars-export-icon-box csv">
                                <FileCode size={15} />
                            </div>
                            <div className="stars-export-text">
                                <span className="stars-export-title">{csvTitle}</span>
                                <span className="stars-export-desc">{csvDesc}</span>
                            </div>
                        </button>
                    )}

                    {extraItems.map((item) => (
                        <button
                            key={item.key}
                            type="button"
                            className="stars-export-item"
                            role="menuitem"
                            data-testid={item.testId}
                            disabled={isExporting}
                            onClick={() => {
                                setOpen(false);
                                item.onClick();
                            }}
                        >
                            <div className={`stars-export-icon-box ${item.iconVariant || 'csv'}`}>
                                {item.iconVariant === 'pdf' ? (
                                    <FileText size={15} />
                                ) : item.iconVariant === 'excel' ? (
                                    <FileSpreadsheet size={15} />
                                ) : (
                                    <FileCode size={15} />
                                )}
                            </div>
                            <div className="stars-export-text">
                                <span className="stars-export-title">{item.title}</span>
                                <span className="stars-export-desc">{item.desc}</span>
                            </div>
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
};

export default ExportDropdown;
