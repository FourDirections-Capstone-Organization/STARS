import React, { useState, useCallback, useEffect, useRef } from 'react';
import axios from 'axios';
import { Sparkles, Check, RefreshCw, X, AlertCircle, Loader2 } from 'lucide-react';
import { aiService, TaskTextSuggestionMode } from '../../services/aiService';
import './AiTextSuggestControl.css';

export const MIN_TITLE_LENGTH_FOR_AI = 3;
export const MIN_DESCRIPTION_LENGTH_FOR_AI = 10;

export interface UseAiTextSuggestionOptions {
    mode: TaskTextSuggestionMode;
    sourceText: string;
    classification?: number;
    priority?: number;
    departmentName?: string;
    isDelivery?: boolean;
}

export interface AiTextSuggestionState {
    suggestion: string | null;
    fromCache: boolean;
    loading: boolean;
    error: string | null;
    canSuggest: boolean;
    disabledReason: string;
    requestSuggestion: (regenerate?: boolean) => Promise<void>;
    dismiss: () => void;
    clearError: () => void;
    reset: () => void;
}

// ─── Bounded client-side session cache ───

export const CLIENT_SUGGESTION_CACHE_MAX = 20;
const clientSuggestionCache = new Map<string, string>();

/** Collapses whitespace and lowercases, mirroring the backend cache-key normalization. */
export function normalizeSuggestionText(value?: string | null): string {
    return value ? value.trim().replace(/\s+/g, ' ').toLowerCase() : '';
}

function buildClientCacheKey(
    mode: TaskTextSuggestionMode,
    source: string,
    classification?: number,
    priority?: number,
    departmentName?: string,
    isDelivery?: boolean,
): string {
    return [
        mode,
        normalizeSuggestionText(source),
        classification ?? '',
        priority ?? '',
        normalizeSuggestionText(departmentName),
        isDelivery === true ? '1' : '0',
    ].join('|');
}

function readClientCache(key: string): string | undefined {
    const value = clientSuggestionCache.get(key);
    if (value !== undefined) {
        // Refresh recency so the least recently used entry is evicted first.
        clientSuggestionCache.delete(key);
        clientSuggestionCache.set(key, value);
    }
    return value;
}

function writeClientCache(key: string, value: string): void {
    clientSuggestionCache.delete(key);
    clientSuggestionCache.set(key, value);
    while (clientSuggestionCache.size > CLIENT_SUGGESTION_CACHE_MAX) {
        const oldest = clientSuggestionCache.keys().next().value;
        if (oldest === undefined) break;
        clientSuggestionCache.delete(oldest);
    }
}

/** Empties the client-side suggestion cache (used by tests). */
export function clearAiSuggestionClientCache(): void {
    clientSuggestionCache.clear();
}

/** Number of entries in the client-side suggestion cache (used by tests). */
export function getAiSuggestionClientCacheSize(): number {
    return clientSuggestionCache.size;
}

function isCancellation(err: any): boolean {
    return axios.isCancel(err) || err?.name === 'CanceledError' || err?.name === 'AbortError';
}

function describeSuggestionError(err: any): string {
    const serverMessage: string | undefined = err?.response?.data?.message;
    if (serverMessage) return serverMessage;

    switch (err?.response?.status) {
        case 429:
            return 'AI suggestion limit reached. Please wait a moment and try again.';
        case 503:
            return 'AI suggestion service is currently unavailable.';
        case 504:
            return 'AI suggestion timed out. Please try again.';
        case 502:
            return 'AI suggestion service returned an invalid response. Please try again.';
        default:
            return err?.response
                ? 'Unable to generate AI suggestion.'
                : 'Unable to reach AI suggestion service.';
    }
}

/**
 * Hook managing bidirectional AI task text suggestion state (Title <-> Description).
 */
export function useAiTextSuggestion({
    mode,
    sourceText,
    classification,
    priority,
    departmentName,
    isDelivery,
}: UseAiTextSuggestionOptions): AiTextSuggestionState {
    const [suggestion, setSuggestion] = useState<string | null>(null);
    const [fromCache, setFromCache] = useState(false);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const abortRef = useRef<AbortController | null>(null);

    const trimmed = sourceText.trim();
    const minLength = mode === 'description' ? MIN_TITLE_LENGTH_FOR_AI : MIN_DESCRIPTION_LENGTH_FOR_AI;
    const canSuggest = trimmed.length >= minLength;

    const disabledReason = canSuggest
        ? ''
        : mode === 'description'
            ? `Enter at least ${MIN_TITLE_LENGTH_FOR_AI} characters in Task Title to get an AI description`
            : `Enter at least ${MIN_DESCRIPTION_LENGTH_FOR_AI} characters in Description to get an AI title`;

    const abortInFlight = useCallback(() => {
        if (abortRef.current) {
            abortRef.current.abort();
            abortRef.current = null;
            setLoading(false);
        }
    }, []);

    // Abort any in-flight request on unmount.
    useEffect(() => () => {
        abortRef.current?.abort();
        abortRef.current = null;
    }, []);

    // When the source text changes, any in-flight response is stale and any error no longer applies.
    // When it drops below the minimum (e.g. the form was reset or the modal closed), clear the preview too.
    useEffect(() => {
        abortInFlight();
        setError(null);
        if (!canSuggest) {
            setSuggestion(null);
            setFromCache(false);
        }
    }, [trimmed, canSuggest, abortInFlight]);

    const requestSuggestion = useCallback(async (regenerate = false) => {
        if (!canSuggest) return;

        abortInFlight();
        setError(null);

        const cacheKey = buildClientCacheKey(mode, trimmed, classification, priority, departmentName, isDelivery);
        if (!regenerate) {
            const cached = readClientCache(cacheKey);
            if (cached) {
                setSuggestion(cached);
                setFromCache(true);
                return;
            }
        }

        const controller = new AbortController();
        abortRef.current = controller;
        setLoading(true);

        try {
            const response = await aiService.suggestTaskText(
                {
                    mode,
                    title: mode === 'description' ? trimmed : undefined,
                    description: mode === 'title' ? trimmed : undefined,
                    classification,
                    priority,
                    departmentName,
                    isDelivery,
                    regenerate,
                },
                controller.signal,
            );

            if (controller.signal.aborted) return;

            const body = response?.data;
            if (body?.isSuccess && body.data?.suggestion) {
                writeClientCache(cacheKey, body.data.suggestion);
                setSuggestion(body.data.suggestion);
                setFromCache(Boolean(body.data.fromCache));
            } else {
                setError(body?.message || 'Unable to generate AI suggestion.');
            }
        } catch (err: any) {
            if (controller.signal.aborted || isCancellation(err)) return;
            setError(describeSuggestionError(err));
        } finally {
            if (abortRef.current === controller) {
                abortRef.current = null;
                setLoading(false);
            }
        }
    }, [canSuggest, abortInFlight, mode, trimmed, classification, priority, departmentName, isDelivery]);

    const dismiss = useCallback(() => {
        abortInFlight();
        setSuggestion(null);
        setFromCache(false);
    }, [abortInFlight]);

    const clearError = useCallback(() => {
        setError(null);
    }, []);

    const reset = useCallback(() => {
        abortInFlight();
        setSuggestion(null);
        setFromCache(false);
        setError(null);
    }, [abortInFlight]);

    return {
        suggestion,
        fromCache,
        loading,
        error,
        canSuggest,
        disabledReason,
        requestSuggestion,
        dismiss,
        clearError,
        reset,
    };
}

interface AiTextSuggestButtonProps {
    mode: TaskTextSuggestionMode;
    state: AiTextSuggestionState;
    disabled?: boolean;
}

export const AiTextSuggestButton: React.FC<AiTextSuggestButtonProps> = ({
    mode,
    state,
    disabled = false,
}) => {
    const label = mode === 'description' ? 'AI Suggest Description' : 'AI Suggest Title';
    const isDisabled = disabled || state.loading || !state.canSuggest;

    return (
        <button
            type="button"
            className="ai-suggest-btn"
            disabled={isDisabled}
            title={state.disabledReason || `Generate ${mode} recommendation using AI`}
            aria-label={label}
            onClick={() => state.requestSuggestion(false)}
        >
            {state.loading ? (
                <Loader2 size={12} className="ai-suggest-spin" />
            ) : (
                <Sparkles size={12} />
            )}
            <span>{state.loading ? 'Generating…' : label}</span>
        </button>
    );
};

interface AiTextSuggestPreviewProps {
    mode: TaskTextSuggestionMode;
    state: AiTextSuggestionState;
    onApply: (text: string) => void;
    disabled?: boolean;
}

export const AiTextSuggestPreview: React.FC<AiTextSuggestPreviewProps> = ({
    mode,
    state,
    onApply,
    disabled = false,
}) => {
    if (!state.suggestion && !state.error) {
        return null;
    }

    return (
        <>
            {state.error && (
                <div className="ai-suggest-error" role="alert">
                    <div className="ai-suggest-error-left">
                        <AlertCircle size={13} />
                        <span>{state.error}</span>
                    </div>
                    <button
                        type="button"
                        className="ai-suggest-action-btn ai-suggest-action-secondary"
                        onClick={state.clearError}
                        aria-label="Dismiss AI error"
                    >
                        <X size={12} />
                    </button>
                </div>
            )}

            {state.suggestion && (
                <div className="ai-suggest-preview" role="region" aria-label={`AI recommended ${mode}`}>
                    <div className="ai-suggest-preview-header">
                        <span className="ai-suggest-preview-title">
                            <Sparkles size={12} />
                            {mode === 'description' ? 'AI Recommended Description' : 'AI Recommended Title'}
                        </span>
                        {state.fromCache && (
                            <span className="ai-suggest-cache-badge">Cached</span>
                        )}
                    </div>
                    <p className="ai-suggest-preview-text">{state.suggestion}</p>
                    <div className="ai-suggest-preview-actions">
                        <button
                            type="button"
                            className="ai-suggest-action-btn ai-suggest-action-apply"
                            disabled={disabled || state.loading}
                            onClick={() => {
                                if (state.suggestion) {
                                    onApply(state.suggestion);
                                    state.dismiss();
                                }
                            }}
                        >
                            <Check size={12} />
                            Apply
                        </button>
                        <button
                            type="button"
                            className="ai-suggest-action-btn ai-suggest-action-secondary"
                            disabled={disabled || state.loading}
                            onClick={() => state.requestSuggestion(true)}
                        >
                            <RefreshCw size={12} className={state.loading ? 'ai-suggest-spin' : ''} />
                            Regenerate
                        </button>
                        <button
                            type="button"
                            className="ai-suggest-action-btn ai-suggest-action-secondary"
                            disabled={state.loading}
                            onClick={state.dismiss}
                        >
                            <X size={12} />
                            Dismiss
                        </button>
                    </div>
                </div>
            )}
        </>
    );
};
