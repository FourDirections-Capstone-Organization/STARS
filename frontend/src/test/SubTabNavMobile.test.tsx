import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import SubTabNav from '../components/ui/SubTabNav';

describe('SubTabNav responsive mobile dropdown', () => {
    const tabs = [
        { key: 'kpi-tracking', label: 'KPI Tracking' },
        { key: 'task-completion', label: 'Task Completion', badge: 3 },
        { key: 'financial-report', label: 'Financial Report' },
    ];

    it('renders mobile dropdown trigger with active tab label and switches tabs on selection', () => {
        const onTabChange = vi.fn();
        render(<SubTabNav tabs={tabs} activeTab="kpi-tracking" onTabChange={onTabChange} />);

        const trigger = screen.getByRole('button', { expanded: false });
        expect(trigger).toHaveTextContent('KPI Tracking');

        fireEvent.click(trigger);
        expect(trigger).toHaveAttribute('aria-expanded', 'true');

        const listbox = screen.getByRole('listbox');
        expect(listbox).toBeInTheDocument();

        const options = screen.getAllByRole('option');
        expect(options).toHaveLength(3);
        expect(options[0]).toHaveAttribute('aria-selected', 'true');

        fireEvent.click(options[1]);
        expect(onTabChange).toHaveBeenCalledWith('task-completion');
        expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    });
});
