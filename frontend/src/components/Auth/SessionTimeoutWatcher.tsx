import { useEffect, useState } from 'react';
import { AlertTriangle, LogOut } from 'lucide-react';
import { useSessionTimeout } from './useSessionTimeout';
import { useAppNavigate } from './useAppNavigate';
import {
    SESSION_SUPERSEDED_COUNTDOWN_SECONDS,
    isDeviceLoggedIn,
    redirectForSessionSuperseded,
    registerSessionSupersededHandler,
} from './sessionSuperseded';
import './SessionSupersededModal.css';

function getSessionEndedTitle(code?: string): string {
    if (code === 'SESSION_TIMEOUT' || code === 'SESSION_EXPIRED') {
        return 'Session Expired';
    }
    if (code === 'SESSION_REVOKED') {
        return 'Session Revoked';
    }
    return 'Session Ended';
}

function getDefaultSessionEndedMessage(code?: string): string {
    if (code === 'SESSION_TIMEOUT' || code === 'SESSION_EXPIRED') {
        return 'Your session has expired due to inactivity. Please log in again.';
    }
    if (code === 'SESSION_REVOKED') {
        return 'This session was revoked from another device. Please log in again.';
    }
    return 'Your session has ended. Please log in again.';
}

export default function SessionTimeoutWatcher() {
    useAppNavigate();
    useSessionTimeout();

    const [endedState, setEndedState] = useState<{ message: string; code?: string } | null>(null);
    const [secondsLeft, setSecondsLeft] = useState(SESSION_SUPERSEDED_COUNTDOWN_SECONDS);

    useEffect(() => {
        registerSessionSupersededHandler((msg, code) => {
            if (!isDeviceLoggedIn()) return;
            setEndedState({
                message: msg?.trim() || getDefaultSessionEndedMessage(code),
                code,
            });
            setSecondsLeft(SESSION_SUPERSEDED_COUNTDOWN_SECONDS);
        });
        return () => {
            registerSessionSupersededHandler(null);
        };
    }, []);

    useEffect(() => {
        if (!endedState) return;
        if (!isDeviceLoggedIn()) {
            setEndedState(null);
            return;
        }
        if (secondsLeft <= 0) {
            redirectForSessionSuperseded(endedState.code);
            return;
        }
        const timer = setTimeout(() => {
            setSecondsLeft((prev) => prev - 1);
        }, 1000);
        return () => clearTimeout(timer);
    }, [endedState, secondsLeft]);

    if (endedState && isDeviceLoggedIn()) {
        return (
            <div
                className="session-superseded-overlay"
                role="alertdialog"
                aria-modal="true"
                aria-labelledby="session-superseded-title"
                data-testid="session-superseded-modal"
            >
                <div className="session-superseded-modal">
                    <div className="session-superseded-header">
                        <div className="session-superseded-icon">
                            <AlertTriangle size={20} />
                        </div>
                        <div>
                            <h3 id="session-superseded-title" className="session-superseded-title">
                                {getSessionEndedTitle(endedState.code)}
                            </h3>
                            <p className="session-superseded-desc">{endedState.message}</p>
                        </div>
                    </div>

                    <div className="session-superseded-countdown" data-testid="session-superseded-countdown">
                        <span>Automatically logging you out in</span>
                        <span className="session-superseded-seconds">{secondsLeft}s</span>
                    </div>
                    <div
                        className="session-superseded-progress"
                        role="progressbar"
                        aria-label="Time remaining before automatic logout"
                        aria-valuemin={0}
                        aria-valuemax={SESSION_SUPERSEDED_COUNTDOWN_SECONDS}
                        aria-valuenow={secondsLeft}
                        data-testid="session-superseded-progress"
                    >
                        <div
                            className="session-superseded-progress-bar"
                            style={{ width: `${(secondsLeft / SESSION_SUPERSEDED_COUNTDOWN_SECONDS) * 100}%` }}
                        />
                    </div>

                    <div className="session-superseded-actions">
                        <button
                            type="button"
                            className="session-superseded-btn"
                            onClick={() => redirectForSessionSuperseded(endedState.code)}
                        >
                            <LogOut size={14} />
                            Log Out Now
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    return null;
}
