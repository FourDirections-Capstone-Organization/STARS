import React, { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Lock, ArrowLeft, Package, AlertCircle, UserX, Clock, KeyRound } from 'lucide-react';
import { getCentralLoginUrl } from '../../components/Auth/authRedirect';
import { AUTH_LOCKED_OUT, computeLockoutDeadlineMs, formatCountdown, useLockoutCountdown } from '../../utils/loginLockout';
import './account_locked.css';

function FeatureItem({ title, description }: { title: string; description: string }) {
    return (
        <div className="feature-item">
            <strong>{title}</strong>
            <span>{description}</span>
        </div>
    );
}

type RestrictionType = 'temporary' | 'failed' | 'leave' | 'deactivated';

interface ReasonMeta {
    icon: React.ReactNode;
    title: string;
    description: string;
    why: string;
    type: RestrictionType;
}

const TEMPORARY_META: ReasonMeta = {
    icon: <Clock size={18} />,
    title: 'Temporarily Locked',
    description: 'Your account is temporarily locked after too many failed sign-in attempts.',
    why: 'This lockout expires on its own. You can sign in again once the timer ends, reset your password now, or ask a Manager to unlock your account early.',
    type: 'temporary',
};

function getReasonMeta(reason: string): ReasonMeta {
    const r = reason.toLowerCase();

    if (r.includes('temporarily locked')) {
        return TEMPORARY_META;
    }

    // Legacy permanent lockout (accounts deactivated by the former failed-login rule).
    if (r.includes('failed login') || r.includes('attempts')) {
        return {
            icon: <Lock size={18} />,
            title: 'Too Many Failed Attempts',
            description: 'Your account was locked after repeated failed login attempts and must be reactivated by a Manager.',
            why: 'This lock does not expire on its own. A Manager must verify your identity and reactivate your account.',
            type: 'failed',
        };
    }

    if (r.includes('leave')) {
        return {
            icon: <Clock size={18} />,
            title: 'Account On Leave',
            description: 'Your account is currently on leave and cannot be accessed.',
            why: 'Access is restricted while your account is in leave status. Contact your administrator for emergency access.',
            type: 'leave',
        };
    }

    return {
        icon: <UserX size={18} />,
        title: 'Account Deactivated',
        description: 'Your account has been deactivated by a Manager.',
        why: 'An administrator has manually deactivated your account. Please contact them directly for reactivation.',
        type: 'deactivated',
    };
}

interface AccountLockedState {
    employeeNumber?: string;
    employeeName?: string;
    reason?: string;
    code?: string;
    lockoutEndUtc?: string;
    retryAfterSeconds?: number;
    lockoutTier?: number;
}

// ─── Main Component ────────────────────────────────────────────────────────────

export default function AccountLocked() {
    const location = useLocation();
    const params = new URLSearchParams(location.search);
    const state = location.state as AccountLockedState | null;

    const employeeNumber = state?.employeeNumber || params.get('employeeNumber') || '—';
    const employeeName = state?.employeeName || `Employee #${employeeNumber}`;
    const reason = state?.reason || '';

    const hasLockoutTiming = state?.lockoutEndUtc != null || state?.retryAfterSeconds != null;
    const isTemporary = state?.code === AUTH_LOCKED_OUT || hasLockoutTiming || reason.toLowerCase().includes('temporarily locked');
    const meta = isTemporary ? TEMPORARY_META : getReasonMeta(reason);
    const tier = typeof state?.lockoutTier === 'number' && state.lockoutTier > 0 ? state.lockoutTier : null;

    // Fixed once on arrival; the countdown then runs on the local clock (no polling).
    const [deadlineMs] = useState<number | null>(() =>
        isTemporary && hasLockoutTiming ? computeLockoutDeadlineMs(state?.retryAfterSeconds, state?.lockoutEndUtc) : null
    );
    const secondsLeft = useLockoutCountdown(deadlineMs);
    const temporaryExpired = isTemporary && deadlineMs !== null && secondsLeft === 0;

    const initials = employeeName
        .split(' ')
        .map(n => n[0])
        .slice(0, 2)
        .join('')
        .toUpperCase();

    const goToLogin = () => {
        window.location.href = getCentralLoginUrl();
    };

    return (
        <div className="locked-page">

            {/* LEFT PANEL */}
            <aside className="locked-left">
                <div className="locked-left-content">
                    <div className="login-brand">
                        <div className="brand-icon"><Package size={20} /></div>
                        <div>
                            <h1 className="brand-name">Speedex</h1>
                            <p className="brand-sub">COURIER & FORWARDER, INC.</p>
                        </div>
                    </div>
                    <div className="login-headline">
                        <h2>
                            Secure access,<br />
                            <span className="headline-accent">protected operations.</span>
                        </h2>
                        <p className="headline-body">
                            Your account security is our priority.
                            Multiple failed attempts trigger protection mechanisms.
                        </p>
                    </div>
                    <p className="brand-sub">HOW TO UNLOCK YOUR ACCOUNT?</p>
                    {isTemporary ? (
                        <div className="feature-list">
                            <FeatureItem title="OPTION 1" description="Wait for the timer to end, then sign in again." />
                            <FeatureItem title="OPTION 2" description="Reset your password with Forgot Password to unlock right away." />
                            <FeatureItem title="OPTION 3" description="Ask a Manager to unlock your account early." />
                        </div>
                    ) : (
                        <div className="feature-list">
                            <FeatureItem title="STEP 1" description="Contact your Manager." />
                            <FeatureItem title="STEP 2" description="A Manager will verify your identity and reactivate your account." />
                            <FeatureItem title="STEP 3" description="You will receive a new system-generated password." />
                        </div>
                    )}
                </div>
            </aside>

            {/* RIGHT PANEL */}
            <div className="locked-right">
                <div className="locked-card">
                    <div className="locked-header">
                        <div className="locked-icon-wrapper">{isTemporary ? <Clock size={32} /> : <Lock size={32} />}</div>
                        <span className="locked-label label" style={{ color: 'var(--status-failed)' }}>
                            {isTemporary ? 'TEMPORARY LOCKOUT' : 'ACCOUNT LOCKED'}
                        </span>
                        <h2 className="locked-title">{temporaryExpired ? 'Lockout Ended' : 'Access Restricted'}</h2>
                        <p className="locked-text">
                            {temporaryExpired ? 'Your temporary lockout has ended. You can sign in again.' : meta.description}
                        </p>
                    </div>

                    {isTemporary && deadlineMs !== null && !temporaryExpired && (
                        <div className="locked-countdown" data-testid="account-locked-countdown" role="timer" aria-live="polite">
                            <span className="locked-countdown-label">
                                Try again in{tier !== null ? ` · Tier ${tier}` : ''}
                            </span>
                            <span className="locked-countdown-value">{formatCountdown(secondsLeft)}</span>
                        </div>
                    )}

                    <div className="locked-info-box">
                        <div className="locked-info-icon"><AlertCircle size={18} /></div>
                        <div>
                            <strong>{meta.title}</strong>
                            <p>{meta.why}</p>
                        </div>
                    </div>

                    <div className="locked-user-card">
                        <div className="locked-user-avatar">{initials}</div>
                        <div className="locked-user-info">
                            <strong>{employeeNumber}</strong>
                            <span>{employeeName !== 'Employee' ? employeeName : '—'}</span>
                        </div>
                        <span className="locked-user-badge">
                            {meta.icon}
                            {meta.title}
                        </span>
                    </div>

                    {isTemporary && temporaryExpired && (
                        <button type="button" className="locked-contact-btn" onClick={goToLogin}>
                            Return to Login
                        </button>
                    )}

                    {isTemporary && !temporaryExpired && (
                        <Link to="/forgotpassword_page" className="locked-contact-btn locked-reset-link">
                            <KeyRound size={16} />
                            Forgot Password
                        </Link>
                    )}

                    {!temporaryExpired && (
                        <button type="button" className="locked-back-link" onClick={goToLogin}>
                            <ArrowLeft size={16} />
                            Back to Login
                        </button>
                    )}

                    <div className="locked-footer">
                        © 2026{' '}
                        <a href="#">Speedex Courier & Forwarder, Inc.</a>
                        {' '}· All rights reserved.
                    </div>
                </div>
            </div>

        </div>
    );
}
