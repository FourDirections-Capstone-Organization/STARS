import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import React, { useState } from 'react';
import type { AxiosResponse } from 'axios';
import {
    useAiTextSuggestion,
    AiTextSuggestButton,
    AiTextSuggestPreview,
    clearAiSuggestionClientCache,
    getAiSuggestionClientCacheSize,
    CLIENT_SUGGESTION_CACHE_MAX,
} from '../components/AiTextSuggestControl/AiTextSuggestControl';
import { aiService, ApiResponse, TaskTextSuggestionResponse } from '../services/aiService';

vi.mock('../services/aiService', () => ({
    aiService: {
        suggestTaskText: vi.fn(),
    },
}));

/** Builds a realistic AxiosResponse wrapper, matching what api.post resolves with at runtime. */
const axiosOk = (
    body: ApiResponse<TaskTextSuggestionResponse>
): AxiosResponse<ApiResponse<TaskTextSuggestionResponse>> => ({
    data: body,
    status: 200,
    statusText: 'OK',
    headers: {},
    config: {} as AxiosResponse['config'],
});

const Harness: React.FC<{ initialTitle?: string; initialDesc?: string }> = ({
    initialTitle = '',
    initialDesc = '',
}) => {
    const [title, setTitle] = useState(initialTitle);
    const [description, setDescription] = useState(initialDesc);

    const descSuggest = useAiTextSuggestion({
        mode: 'description',
        sourceText: title,
        classification: 0,
        priority: 1,
    });

    const titleSuggest = useAiTextSuggestion({
        mode: 'title',
        sourceText: description,
        classification: 0,
        priority: 1,
    });

    return (
        <div>
            <input
                aria-label="Task Title"
                value={title}
                onChange={e => setTitle(e.target.value)}
            />
            <AiTextSuggestButton mode="title" state={titleSuggest} />
            <AiTextSuggestPreview mode="title" state={titleSuggest} onApply={setTitle} />

            <textarea
                aria-label="Description"
                value={description}
                onChange={e => setDescription(e.target.value)}
            />
            <AiTextSuggestButton mode="description" state={descSuggest} />
            <AiTextSuggestPreview mode="description" state={descSuggest} onApply={setDescription} />
        </div>
    );
};

describe('AiTextSuggestControl', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        clearAiSuggestionClientCache();
    });

    it('disables suggest buttons when source inputs are below minimum lengths', () => {
        render(<Harness initialTitle="Hi" initialDesc="Too short" />);

        expect(screen.getByRole('button', { name: 'AI Suggest Description' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'AI Suggest Title' })).toBeDisabled();
    });

    it('recommends description from title and applies it on Apply click', async () => {
        vi.mocked(aiService.suggestTaskText).mockResolvedValueOnce(axiosOk({
            isSuccess: true,
            message: 'OK',
            data: {
                mode: 'description',
                suggestion: 'Inspect all waybills for Route 4 and confirm recipient signatures.',
                fromCache: false,
            },
        }));

        render(<Harness initialTitle="Audit Route 4 Waybills" />);

        const btn = screen.getByRole('button', { name: 'AI Suggest Description' });
        expect(btn).toBeEnabled();
        fireEvent.click(btn);

        await waitFor(() => {
            expect(screen.getByText('Inspect all waybills for Route 4 and confirm recipient signatures.')).toBeInTheDocument();
        });

        fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

        expect((screen.getByLabelText('Description') as HTMLTextAreaElement).value).toBe(
            'Inspect all waybills for Route 4 and confirm recipient signatures.'
        );
    });

    it('recommends title from description and supports Regenerate and Dismiss', async () => {
        vi.mocked(aiService.suggestTaskText)
            .mockResolvedValueOnce(axiosOk({
                isSuccess: true,
                message: 'OK',
                data: {
                    mode: 'title',
                    suggestion: 'Reconcile Monthly COD Collections',
                    fromCache: true,
                },
            }))
            .mockResolvedValueOnce(axiosOk({
                isSuccess: true,
                message: 'OK',
                data: {
                    mode: 'title',
                    suggestion: 'Audit Monthly COD Collection Logs',
                    fromCache: false,
                },
            }));

        render(
            <Harness initialDesc="Verify all cash-on-delivery collections from couriers and reconcile against finance deposit slips." />
        );

        fireEvent.click(screen.getByRole('button', { name: 'AI Suggest Title' }));

        await waitFor(() => {
            expect(screen.getByText('Reconcile Monthly COD Collections')).toBeInTheDocument();
            expect(screen.getByText('Cached')).toBeInTheDocument();
        });

        fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));

        await waitFor(() => {
            expect(aiService.suggestTaskText).toHaveBeenLastCalledWith(
                expect.objectContaining({ mode: 'title', regenerate: true }),
                expect.any(AbortSignal)
            );
            expect(screen.getByText('Audit Monthly COD Collection Logs')).toBeInTheDocument();
        });

        fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
        expect(screen.queryByText('Audit Monthly COD Collection Logs')).not.toBeInTheDocument();
    });

    const okBody = (mode: 'title' | 'description', suggestion: string, fromCache = false) =>
        axiosOk({ isSuccess: true, message: 'OK', data: { mode, suggestion, fromCache } });

    const httpError = (status: number, message?: string) =>
        Object.assign(new Error(`Request failed with status code ${status}`), {
            isAxiosError: true,
            response: { status, data: message ? { isSuccess: false, message } : {} },
        });

    const LONG_DESC = 'Verify all cash-on-delivery collections from couriers and reconcile against finance deposit slips.';

    it('shows the server message and never the generic fallback when a success=false body is returned', async () => {
        vi.mocked(aiService.suggestTaskText).mockResolvedValueOnce(axiosOk({
            isSuccess: false,
            message: 'Please enter a longer title.',
            data: null as unknown as TaskTextSuggestionResponse,
        }));
        render(<Harness initialTitle="Audit Route 4 Waybills" />);
        fireEvent.click(screen.getByRole('button', { name: 'AI Suggest Description' }));
        expect(await screen.findByText('Please enter a longer title.')).toBeInTheDocument();
        expect(screen.queryByText('Unable to generate AI suggestion.')).not.toBeInTheDocument();
    });

    it('serves a dismissed suggestion from the client cache without a second network call', async () => {
        vi.mocked(aiService.suggestTaskText).mockResolvedValueOnce(okBody('title', 'Reconcile Monthly COD Collections'));
        render(<Harness initialDesc={LONG_DESC} />);

        fireEvent.click(screen.getByRole('button', { name: 'AI Suggest Title' }));
        await screen.findByText('Reconcile Monthly COD Collections');
        expect(screen.queryByText('Cached')).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
        fireEvent.click(screen.getByRole('button', { name: 'AI Suggest Title' }));

        expect(await screen.findByText('Reconcile Monthly COD Collections')).toBeInTheDocument();
        expect(screen.getByText('Cached')).toBeInTheDocument();
        expect(aiService.suggestTaskText).toHaveBeenCalledTimes(1);
    });

    it('treats case and whitespace variants of the source text as the same cache entry', async () => {
        vi.mocked(aiService.suggestTaskText).mockResolvedValueOnce(okBody('description', 'Inspect Route 4 waybills.'));
        render(<Harness initialTitle="Audit Route 4" />);

        fireEvent.click(screen.getByRole('button', { name: 'AI Suggest Description' }));
        await screen.findByText('Inspect Route 4 waybills.');
        fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));

        fireEvent.change(screen.getByLabelText('Task Title'), { target: { value: '  audit   ROUTE 4 ' } });
        fireEvent.click(screen.getByRole('button', { name: 'AI Suggest Description' }));

        expect(await screen.findByText('Cached')).toBeInTheDocument();
        expect(aiService.suggestTaskText).toHaveBeenCalledTimes(1);
    });

    it('Regenerate bypasses the client cache and refreshes it', async () => {
        vi.mocked(aiService.suggestTaskText)
            .mockResolvedValueOnce(okBody('title', 'First Title'))
            .mockResolvedValueOnce(okBody('title', 'Second Title'));
        render(<Harness initialDesc={LONG_DESC} />);

        fireEvent.click(screen.getByRole('button', { name: 'AI Suggest Title' }));
        await screen.findByText('First Title');
        fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));
        await screen.findByText('Second Title');
        expect(aiService.suggestTaskText).toHaveBeenCalledTimes(2);

        fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
        fireEvent.click(screen.getByRole('button', { name: 'AI Suggest Title' }));
        expect(await screen.findByText('Second Title')).toBeInTheDocument();
        expect(aiService.suggestTaskText).toHaveBeenCalledTimes(2);
    });

    it('bounds the client cache to its maximum size', async () => {
        vi.mocked(aiService.suggestTaskText).mockImplementation(async () => okBody('description', 'Some description.'));
        render(<Harness initialTitle="Title 000" />);

        for (let i = 0; i < CLIENT_SUGGESTION_CACHE_MAX + 5; i++) {
            fireEvent.change(screen.getByLabelText('Task Title'), { target: { value: `Title ${String(i).padStart(3, '0')}` } });
            fireEvent.click(screen.getByRole('button', { name: 'AI Suggest Description' }));
            await screen.findByText('Some description.');
            fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
        }
        expect(getAiSuggestionClientCacheSize()).toBe(CLIENT_SUGGESTION_CACHE_MAX);
    });

    it('aborts the in-flight request on unmount without showing an error', async () => {
        let captured: AbortSignal | undefined;
        vi.mocked(aiService.suggestTaskText).mockImplementation((_payload, signal) => {
            captured = signal;
            return new Promise(() => { /* never resolves */ });
        });
        const { unmount } = render(<Harness initialTitle="Audit Route 4 Waybills" />);
        fireEvent.click(screen.getByRole('button', { name: 'AI Suggest Description' }));
        await waitFor(() => expect(captured).toBeDefined());

        unmount();
        expect(captured!.aborted).toBe(true);
    });

    it('aborts a pending request when the source text changes and ignores its late response', async () => {
        let resolveFirst: (v: AxiosResponse<ApiResponse<TaskTextSuggestionResponse>>) => void = () => {};
        const signals: AbortSignal[] = [];
        vi.mocked(aiService.suggestTaskText).mockImplementationOnce((_p, signal) => {
            signals.push(signal!);
            return new Promise(resolve => { resolveFirst = resolve; });
        });
        render(<Harness initialTitle="Audit Route 4 Waybills" />);
        fireEvent.click(screen.getByRole('button', { name: 'AI Suggest Description' }));
        await waitFor(() => expect(signals).toHaveLength(1));

        fireEvent.change(screen.getByLabelText('Task Title'), { target: { value: 'Completely different title' } });
        expect(signals[0].aborted).toBe(true);

        await act(async () => { resolveFirst(okBody('description', 'Stale description.')); });
        expect(screen.queryByText('Stale description.')).not.toBeInTheDocument();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'AI Suggest Description' })).toBeEnabled();
    });

    it('does not flash an error banner when a request is cancelled', async () => {
        vi.mocked(aiService.suggestTaskText).mockRejectedValueOnce(Object.assign(new Error('canceled'), { name: 'CanceledError' }));
        render(<Harness initialTitle="Audit Route 4 Waybills" />);
        fireEvent.click(screen.getByRole('button', { name: 'AI Suggest Description' }));
        await waitFor(() => expect(aiService.suggestTaskText).toHaveBeenCalled());
        await waitFor(() => expect(screen.getByRole('button', { name: 'AI Suggest Description' })).toBeEnabled());
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('clears a stale suggestion and error when the source text is cleared (modal reset)', async () => {
        vi.mocked(aiService.suggestTaskText).mockResolvedValueOnce(okBody('description', 'Inspect Route 4 waybills.'));
        render(<Harness initialTitle="Audit Route 4 Waybills" />);
        fireEvent.click(screen.getByRole('button', { name: 'AI Suggest Description' }));
        await screen.findByText('Inspect Route 4 waybills.');

        fireEvent.change(screen.getByLabelText('Task Title'), { target: { value: '' } });
        expect(screen.queryByText('Inspect Route 4 waybills.')).not.toBeInTheDocument();

        vi.mocked(aiService.suggestTaskText).mockRejectedValueOnce(httpError(503, 'Service down'));
        fireEvent.change(screen.getByLabelText('Task Title'), { target: { value: 'Another Task Title' } });
        fireEvent.click(screen.getByRole('button', { name: 'AI Suggest Description' }));
        await screen.findByText('Service down');

        fireEvent.change(screen.getByLabelText('Task Title'), { target: { value: '' } });
        expect(screen.queryByText('Service down')).not.toBeInTheDocument();
    });

    it.each([
        [400, 'Please enter a longer title.'],
        [429, 'AI suggestion service is busy (HTTP 429). Please wait a moment and try again.'],
        [502, 'AI suggestion service returned an error (HTTP 500). Please try again.'],
        [503, 'AI suggestion is unavailable because the Groq API key is not configured.'],
        [504, 'AI suggestion service took too long to respond. Please try again.'],
    ])('displays the exact server message for HTTP %i', async (status, message) => {
        vi.mocked(aiService.suggestTaskText).mockRejectedValueOnce(httpError(status, message));
        render(<Harness initialTitle="Audit Route 4 Waybills" />);
        fireEvent.click(screen.getByRole('button', { name: 'AI Suggest Description' }));

        expect(await screen.findByText(message)).toBeInTheDocument();
        expect(screen.queryByText('Unable to generate AI suggestion.')).not.toBeInTheDocument();
    });

    it.each([
        [429, 'AI suggestion limit reached. Please wait a moment and try again.'],
        [503, 'AI suggestion service is currently unavailable.'],
        [504, 'AI suggestion timed out. Please try again.'],
        [502, 'AI suggestion service returned an invalid response. Please try again.'],
    ])('falls back to an actionable message for HTTP %i without a server message', async (status, message) => {
        vi.mocked(aiService.suggestTaskText).mockRejectedValueOnce(httpError(status));
        render(<Harness initialTitle="Audit Route 4 Waybills" />);
        fireEvent.click(screen.getByRole('button', { name: 'AI Suggest Description' }));
        expect(await screen.findByText(message)).toBeInTheDocument();
    });

    it('reports an unreachable service when there is no HTTP response', async () => {
        vi.mocked(aiService.suggestTaskText).mockRejectedValueOnce(new Error('Network Error'));
        render(<Harness initialTitle="Audit Route 4 Waybills" />);
        fireEvent.click(screen.getByRole('button', { name: 'AI Suggest Description' }));
        expect(await screen.findByText('Unable to reach AI suggestion service.')).toBeInTheDocument();
    });
});
