import React, { useRef } from 'react';
import { Paperclip, X } from 'lucide-react';
import { PROOF_FILE_ACCEPT, formatFileSize, validateProofFile } from '../../services/fomsProofUpload';

export interface ProofFileInputProps {
    id: string;
    file: File | null;
    onChange: (file: File | null) => void;
    onError?: (message: string | null) => void;
    /** 0-100 while uploading, null otherwise. */
    progress?: number | null;
    disabled?: boolean;
    testId?: string;
}

/**
 * File picker for FOMS proof documents (PDF/PNG/JPG/JPEG/WEBP, max 10 MB).
 * Shows the selected file name and size, a clear button, and upload progress.
 */
export const ProofFileInput: React.FC<ProofFileInputProps> = ({
    id,
    file,
    onChange,
    onError,
    progress = null,
    disabled = false,
    testId,
}) => {
    const inputRef = useRef<HTMLInputElement>(null);

    const handleSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
        const selected = e.target.files?.[0] ?? null;
        if (!selected) return;
        const error = validateProofFile(selected);
        if (error) {
            onError?.(error);
            onChange(null);
            e.target.value = '';
            return;
        }
        onError?.(null);
        onChange(selected);
    };

    const handleClear = () => {
        onChange(null);
        onError?.(null);
        if (inputRef.current) inputRef.current.value = '';
    };

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <input
                ref={inputRef}
                id={id}
                type="file"
                accept={PROOF_FILE_ACCEPT}
                onChange={handleSelect}
                disabled={disabled}
                data-testid={testId}
                style={{ fontSize: '0.8rem' }}
            />
            {file && (
                <div
                    data-testid={testId ? `${testId}-selected` : undefined}
                    style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '6px 10px',
                        borderRadius: 8,
                        border: '1px solid #e2e8f0',
                        background: '#f8fafc',
                        fontSize: '0.78rem',
                        color: '#334155',
                    }}
                >
                    <Paperclip size={13} style={{ flexShrink: 0 }} />
                    <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={file.name}>
                        {file.name}
                    </span>
                    <span style={{ color: '#64748b', flexShrink: 0 }}>{formatFileSize(file.size)}</span>
                    {!disabled && (
                        <button
                            type="button"
                            onClick={handleClear}
                            aria-label="Remove selected file"
                            style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#94a3b8', display: 'flex', padding: 0 }}
                        >
                            <X size={14} />
                        </button>
                    )}
                </div>
            )}
            {progress !== null && (
                <div
                    role="progressbar"
                    aria-valuenow={progress}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    style={{ height: 4, borderRadius: 2, background: '#e2e8f0', overflow: 'hidden' }}
                >
                    <div style={{ width: `${progress}%`, height: '100%', background: '#2563eb', transition: 'width 0.2s' }} />
                </div>
            )}
            <span style={{ fontSize: '0.72rem', color: '#64748b' }}>PDF, PNG, JPG or WEBP, up to 10 MB.</span>
        </div>
    );
};

export default ProofFileInput;
