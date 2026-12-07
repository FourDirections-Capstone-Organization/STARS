import React, { useState, useCallback } from 'react';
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

    const trimmed = sourceText.trim();
    const minLength = mode === 'description' ? MIN_TITLE_LENGTH_FOR_AI : MIN_DESCRIPTION_LENGTH_FOR_AI;
    const canSuggest = trimmed.length >= minLength;

    const disabledReason = canSuggest
        ? ''
        : mode === 'description'
            ? `Enter at least ${MIN_TITLE_LENGTH_FOR_AI} characters in Task Title to get an AI description`
            : `Enter at least ${MIN_DESCRIPTION_LENGTH_FOR_AI} characters in Description to get an AI title`;

    const requestSuggestion = useCallback(async (regenerate = false) => {
        if (!canSuggest || loading) return;

        setLoading(true);
        setError(null);

        try {
            const response = await aiService.suggestTaskText({
                mode,
                title: mode === 'description' ? trimmed : undefined,
                description: mode === 'title' ? trimmed : undefined,
                classification,
                priority,
                departmentName,
                isDelivery,
                regenerate,
            });

            if (response?.isSuccess && response.data?.suggestion) {
                setSuggestion(response.data.suggestion);
                setFromCache(Boolean(response.data.fromCache));
            } else {
                setError(response?.message || 'Unable to generate AI suggestion.');
            }
        } catch (err: any) {
            const apiMsg = err?.response?.data?.message || err?.message;
            setError(apiMsg || 'Unable to reach AI suggestion service.');
        } finally {
            setLoading(false);
        }
    }, [canSuggest, loading, mode, trimmed, classification, priority, departmentName, isDelivery]);

    const dismiss = useCallback(() => {
        setSuggestion(null);
        setFromCache(false);
    }, []);

    const clearError = useCallback(() => {
        setError(null);
    }, []);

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
