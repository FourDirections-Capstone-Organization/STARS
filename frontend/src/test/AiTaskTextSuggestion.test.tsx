import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React, { useState } from 'react';
import type { AxiosResponse } from 'axios';
import {
    useAiTextSuggestion,
    AiTextSuggestButton,
    AiTextSuggestPreview,
    clearAiSuggestionClientCache,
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
});
