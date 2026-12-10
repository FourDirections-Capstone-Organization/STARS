import { useState } from 'react';
import { Clock, Loader2, Mail, X } from 'lucide-react';
import api from '../../api';
import { useToast } from '../Toast/Toast';
import './PendingEmailNotice.css';

interface PendingEmailNoticeProps {
    /** Account whose email change is pending (DELETE /api/User/{id}/pending-email). */
    userId?: string | null;
    pendingEmail: string;
    /** The verified address, which keeps receiving notifications until the new one is verified. */
    currentEmail?: string | null;
    /** Called after the server cancelled the change. */
    onCancelled: () => void;
    /** Manager-only resend (admin-resend); omitted on self-service views. */
    resend?: { onResend: () => void; sending: boolean; cooldown: number };
}

/** Pending verify-before-switch email change, with Resend and Cancel. */
export default function PendingEmailNotice({ userId, pendingEmail, currentEmail, onCancelled, resend }: PendingEmailNoticeProps) {
    const { success, error } = useToast();
    const [cancelling, setCancelling] = useState(false);

    const handleCancel = async () => {
        if (cancelling) return;
        if (!userId) {
            error('Could not identify the account. Reload the page and try again.');
            return;
        }
        setCancelling(true);
        try {
            const res = await api.delete(`/api/User/${userId}/pending-email`);
            success(res.data?.message || 'Email change cancelled.');
            onCancelled();
        } catch (err: any) {
            error(err?.response?.data?.message || err?.message || 'Failed to cancel the email change.');
        } finally {
            setCancelling(false);
        }
    };

    return (
        <div className="pending-email-notice" role="status">
            <div className="pending-email-notice__text">
                <span className="pending-email-notice__title">
                    <Clock size={13} /> Pending verification: <strong>{pendingEmail}</strong>
                </span>
                <span className="pending-email-notice__desc">
                    Notifications stay on {currentEmail || 'the current email'} until the new address is verified.
                </span>
            </div>
            <div className="pending-email-notice__actions">
                {resend && (
                    <button
                        type="button"
                        className="pending-email-notice__btn"
                        onClick={resend.onResend}
                        disabled={resend.sending || resend.cooldown > 0 || cancelling}
                    >
                        {resend.sending ? (
                            <><Loader2 size={12} className="spin" /> Sending...</>
                        ) : resend.cooldown > 0 ? (
                            <><Clock size={12} /> Resend in {resend.cooldown}s</>
                        ) : (
                            <><Mail size={12} /> Resend Verification</>
                        )}
                    </button>
                )}
                <button
                    type="button"
                    className="pending-email-notice__btn pending-email-notice__btn--cancel"
                    onClick={handleCancel}
                    disabled={cancelling}
                >
                    {cancelling ? <><Loader2 size={12} className="spin" /> Cancelling...</> : <><X size={12} /> Cancel Change</>}
                </button>
            </div>
        </div>
    );
}
