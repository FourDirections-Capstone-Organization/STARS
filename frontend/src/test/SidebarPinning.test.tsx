import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import Sidebar from '../components/Sidebar/Sidebar';

describe('Sidebar Pinning Feature', () => {
    beforeEach(() => {
        localStorage.clear();
        vi.clearAllMocks();
    });

    it('allows pinning and unpinning individual sub-tabs into the Pinned section', () => {
        const onDashboardClick = vi.fn();
        const onTasksClick = vi.fn();

        render(
            <Sidebar
                navGroups={[
                    {
                        label: 'Modules',
                        items: [
                            {
                                label: 'Task Allocation and Review System',
                                icon: 'ti ti-clipboard-list',
                                subItems: [
                                    { label: 'Dashboard', active: true, onClick: onDashboardClick },
                                    { label: 'Task Management', active: false, onClick: onTasksClick },
                                ],
                            },
                        ],
                    },
                ]}
            />
        );

        // Collapsible group header should not have a pin button
        expect(screen.queryByLabelText(/Pin Task Allocation and Review System/i)).not.toBeInTheDocument();

        // Pin "Task Management" sub-tab
        const pinBtn = screen.getByLabelText('Pin Task Management to top');
        fireEvent.click(pinBtn);

        // Pinned section should appear at the top with "Task Management"
        expect(screen.getByText('Pinned')).toBeInTheDocument();
        const unpinButtons = screen.getAllByLabelText('Unpin Task Management');
        expect(unpinButtons.length).toBe(2); // One in Pinned section, one in original sub-item

        // Clicking the pinned shortcut navigates to Task Management
        const pinnedLabels = screen.getAllByText('Task Management');
        fireEvent.click(pinnedLabels[0]);
        expect(onTasksClick).toHaveBeenCalledTimes(1);

        // Unpinning removes the Pinned section
        fireEvent.click(unpinButtons[0]);
        expect(screen.queryByText('Pinned')).not.toBeInTheDocument();

        // Pin both and test "Unpin all"
        fireEvent.click(screen.getByLabelText('Pin Dashboard to top'));
        fireEvent.click(screen.getByLabelText('Pin Task Management to top'));
        expect(screen.getByText('Pinned')).toBeInTheDocument();
        fireEvent.click(screen.getByLabelText('Unpin all tabs'));
        expect(screen.queryByText('Pinned')).not.toBeInTheDocument();
    });
});
