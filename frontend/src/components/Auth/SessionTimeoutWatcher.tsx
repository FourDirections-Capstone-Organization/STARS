import { useEffect, useState } from 'react';
import { AlertTriangle, LogOut } from 'lucide-react';
import { useSessionTimeout } from './useSessionTimeout';
import { useAppNavigate } from './useAppNavigate';
import {
    SESSION_SUPERSEDED_COUNTDOWN_SECONDS,
    redirectForSessionSuperseded,
    registerSessionSupersededHandler,
} from './sessionSuperseded';
import './SessionSupersededModal.css';

const DEFAULT_MESSAGE =
    'Your account was signed in on another device. For your security, this session will be logged out.';

export default function SessionTimeoutWatcher() {
    useAppNavigate();
    useSessionTimeout();

    const [supersededMessage, setSupersededMessage] = useState<string | null>(null);
    const [secondsLeft, setSecondsLeft] = useState(SESSION_SUPERSEDED_COUNTDOWN_SECONDS);

    useEffect(() => {
        registerSessionSupersededHandler((msg) => {
            setSupersededMessage(msg?.trim() || DEFAULT_MESSAGE);
            setSecondsLeft(SESSION_SUPERSEDED_COUNTDOWN_SECONDS);
        });
        return () => {
            registerSessionSupersededHandler(null);
        };
    }, []);

    useEffect(() => {
        if (!supersededMessage) return;
        if (secondsLeft <= 0) {
            redirectForSessionSuperseded();
            return;
        }
        const timer = setTimeout(() => {
            setSecondsLeft((prev) => prev - 1);
        }, 1000);
        return () => clearTimeout(timer);
    }, [supersededMessage, secondsLeft]);

    if (!supersededMessage) return null;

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
                            Signed In on Another Device
                        </h3>
                        <p className="session-superseded-desc">{supersededMessage}</p>
                    </div>
                </div>

                <div className="session-superseded-countdown" data-testid="session-superseded-countdown">
                    <span>Automatically logging you out in</span>
                    <span className="session-superseded-seconds">{secondsLeft}s</span>
                </div>

                <div className="session-superseded-actions">
                    <button
                        type="button"
                        className="session-superseded-btn"
                        onClick={redirectForSessionSuperseded}
                    >
                        <LogOut size={14} />
                        Log Out Now
                    </button>
                </div>
            </div>
        </div>
    );
}
