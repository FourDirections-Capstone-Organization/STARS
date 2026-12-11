import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import SubTabNav from '../components/ui/SubTabNav';

describe('SubTabNav responsive mobile dropdown', () => {
    const tabs = [
        { key: 'kpi-tracking', label: 'KPI Tracking' },
        { key: 'task-completion', label: 'Task Completion', badge: 3 },
        { key: 'financial-report', label: 'Financial Report' },
    ];

    const originalMatchMedia = window.matchMedia;

    afterEach(() => {
        window.matchMedia = originalMatchMedia;
    });

    it('renders desktop pill bar without duplicating labels on wide viewports', () => {
        window.matchMedia = vi.fn().mockImplementation((query: string) => ({
            matches: false,
            media: query,
            onchange: null,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            addListener: vi.fn(),
            removeListener: vi.fn(),
            dispatchEvent: vi.fn(),
        }));

        const onTabChange = vi.fn();
        render(<SubTabNav tabs={tabs} activeTab="kpi-tracking" onTabChange={onTabChange} />);

        expect(screen.getAllByText('KPI Tracking')).toHaveLength(1);
        fireEvent.click(screen.getByText('Task Completion'));
        expect(onTabChange).toHaveBeenCalledWith('task-completion');
    });

    it('renders mobile dropdown trigger on <= 768px viewports and switches tabs on selection', () => {
        window.matchMedia = vi.fn().mockImplementation((query: string) => ({
            matches: query.includes('768px'),
            media: query,
            onchange: null,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            addListener: vi.fn(),
            removeListener: vi.fn(),
            dispatchEvent: vi.fn(),
        }));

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
