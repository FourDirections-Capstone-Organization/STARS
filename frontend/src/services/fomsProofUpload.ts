import api from '../api';

/**
 * Defects #97 / #101: proof documents (signed receiving copy, corrected receipts)
 * are uploaded through POST /api/foms-integration/tasks/{taskId}/upload-proof,
 * which returns a FOMS-accessible signed URL. Limits mirror the backend.
 */
export const PROOF_FILE_ACCEPT = '.pdf,.png,.jpg,.jpeg,.webp';
export const PROOF_MAX_BYTES = 10 * 1024 * 1024;
const PROOF_EXTENSIONS = ['pdf', 'png', 'jpg', 'jpeg', 'webp'];

export interface ProofUploadResult {
    attachmentId: string;
    fileName: string;
    signedUrl: string;
}

/** Returns an error message, or null when the file is acceptable. */
export function validateProofFile(file: File): string | null {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    if (!file.name.includes('.') || !PROOF_EXTENSIONS.includes(ext)) {
        return 'Unsupported file format. Allowed: PDF, PNG, JPG, JPEG, WEBP.';
    }
    if (file.size === 0) return 'The selected file is empty.';
    if (file.size > PROOF_MAX_BYTES) return 'File exceeds the maximum allowed size (10MB).';
    return null;
}

export function formatFileSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export async function uploadFomsProof(
    taskId: string,
    file: File,
    onProgress?: (percent: number) => void,
): Promise<ProofUploadResult> {
    const formData = new FormData();
    formData.append('file', file);
    const res = await api.upload(`/api/foms-integration/tasks/${taskId}/upload-proof`, formData, {
        onUploadProgress: e => {
            if (onProgress && e.total) onProgress(Math.round((e.loaded / e.total) * 100));
        },
    });
    const body = res.data;
    const data = body?.data ?? body;
    if (body?.isSuccess === false || !data?.signedUrl) {
        throw new Error(body?.message || 'File upload failed.');
    }
    return { attachmentId: data.attachmentId, fileName: data.fileName, signedUrl: data.signedUrl };
}
