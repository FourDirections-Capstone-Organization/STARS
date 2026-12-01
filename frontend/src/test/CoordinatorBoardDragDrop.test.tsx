import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import TaskManager, { TMKanbanBoard } from '../components/TaskManager/TaskManager';
import type { TMTask, TMTeamMember } from '../components/TaskManager/TaskManager';

const mockTeamMembers: TMTeamMember[] = [
    { id: 'u1', name: 'Coordinator One', initials: 'CO', color: '#3b82f6' },
];

const makeTask = (id: string, title: string, status: TMTask['status']): TMTask => ({
    id,
    title,
    status,
    priority: 'Medium',
    dueDate: '2026-12-01',
    assignees: [{ id: 'u1', name: 'Coordinator One' }],
    client: 'Test Client',
    classification: 'General',
});

const createDataTransfer = (taskId: string) => ({
    data: { 'text/plain': taskId } as Record<string, string>,
    setData(type: string, val: string) {
        this.data[type] = val;
    },
    getData(type: string) {
        return this.data[type] || '';
    },
    effectAllowed: 'move',
    dropEffect: 'move',
});

describe('Coordinator Board Drag-and-Drop (FE-1)', () => {
    let onStatusChange: ReturnType<typeof vi.fn>;
    let onMarkDone: ReturnType<typeof vi.fn>;
    let onEdit: ReturnType<typeof vi.fn>;
    let onPushBack: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        onStatusChange = vi.fn();
        onMarkDone = vi.fn();
        onEdit = vi.fn();
        onPushBack = vi.fn();
    });

    const renderBoard = (tasks: TMTask[]) => {
        render(
            <TaskManager
                tasks={tasks}
                teamMembers={mockTeamMembers}
                onNewTask={vi.fn()}
                onEdit={onEdit}
                onView={vi.fn()}
                onArchive={vi.fn()}
                onRestore={vi.fn()}
                onDelete={vi.fn()}
                onMarkDone={onMarkDone}
                onPushBack={onPushBack}
                onStatusChange={onStatusChange}
            />
        );
        const boardBtn = screen.getByRole('button', { name: /board/i });
        fireEvent.click(boardBtn);
    };

    const getColumnContainer = (columnHeading: string) => {
        const heading = screen
            .getAllByText(columnHeading)
            .find(el => el.classList.contains('tm-board-col-title'));
        if (!heading) {
            throw new Error(`Column title "${columnHeading}" not found`);
        }
        return heading.closest('.tm-board-column') as HTMLElement;
    };

    it('dragging To do -> In Progress calls onStatusChange(id, "In Progress")', () => {
        const task = makeTask('t-todo', 'Task To Do', 'To do');
        renderBoard([task]);

        const inProgressCol = getColumnContainer('In Progress');
        const dt = createDataTransfer('t-todo');
        fireEvent.drop(inProgressCol, { dataTransfer: dt });

        expect(onStatusChange).toHaveBeenCalledWith('t-todo', 'In Progress');
        expect(onEdit).not.toHaveBeenCalled();
        expect(onMarkDone).not.toHaveBeenCalled();
    });

    it('dragging In progress -> In Review calls onStatusChange(id, "Done/Pending Review") and does not open onEdit', () => {
        const task = makeTask('t-prog', 'Task In Progress', 'In progress');
        renderBoard([task]);

        const reviewCol = getColumnContainer('In Review');
        const dt = createDataTransfer('t-prog');
        fireEvent.drop(reviewCol, { dataTransfer: dt });

        expect(onStatusChange).toHaveBeenCalledWith('t-prog', 'Done/Pending Review');
        expect(onEdit).not.toHaveBeenCalled();
    });

    it('dragging In progress -> To Do calls onStatusChange(id, "Not Started") and does not open onEdit', () => {
        const task = makeTask('t-prog-2', 'Task In Progress 2', 'In progress');
        renderBoard([task]);

        const todoCol = getColumnContainer('To Do / Backlog');
        const dt = createDataTransfer('t-prog-2');
        fireEvent.drop(todoCol, { dataTransfer: dt });

        expect(onStatusChange).toHaveBeenCalledWith('t-prog-2', 'Not Started');
        expect(onEdit).not.toHaveBeenCalled();
    });

    it('dragging onto the same column is a no-op', () => {
        const task = makeTask('t-same', 'Task Same Col', 'In progress');
        renderBoard([task]);

        const inProgressCol = getColumnContainer('In Progress');
        const dt = createDataTransfer('t-same');
        fireEvent.drop(inProgressCol, { dataTransfer: dt });

        expect(onStatusChange).not.toHaveBeenCalled();
        expect(onMarkDone).not.toHaveBeenCalled();
        expect(onEdit).not.toHaveBeenCalled();
    });

    it('dragging a Done/Completed card to another column is a no-op', () => {
        const task = makeTask('t-done', 'Task Done', 'Done');
        render(
            <TMKanbanBoard
                tasks={[task]}
                onView={vi.fn()}
                onEdit={onEdit}
                onMarkDone={onMarkDone}
                onArchive={vi.fn()}
                onPushBackRequest={onPushBack}
                onStatusChange={onStatusChange}
            />
        );

        const inProgressCol = getColumnContainer('In Progress');
        const dt = createDataTransfer('t-done');
        fireEvent.drop(inProgressCol, { dataTransfer: dt });

        expect(onStatusChange).not.toHaveBeenCalled();
        expect(onMarkDone).not.toHaveBeenCalled();
        expect(onEdit).not.toHaveBeenCalled();
    });

    it('preserves In Review -> In Progress push-back modal and In Review -> Done approval flow', () => {
        const task = makeTask('t-rev', 'Task In Review', 'In review');
        renderBoard([task]);

        // In Review -> In Progress opens push-back modal
        const inProgressCol = getColumnContainer('In Progress');
        fireEvent.drop(inProgressCol, { dataTransfer: createDataTransfer('t-rev') });
        expect(screen.getAllByText(/rework/i).length).toBeGreaterThan(0);

        // In Review -> Done calls onMarkDone
        const doneCol = getColumnContainer('Done / Completed');
        fireEvent.drop(doneCol, { dataTransfer: createDataTransfer('t-rev') });
        expect(onMarkDone).toHaveBeenCalledWith(['t-rev']);
    });

    it('displays Done and Completed tasks in the Done / Completed column in Board view', () => {
        const activeTask = { ...makeTask('t-act', 'Active Board Task', 'In progress'), name: 'Active Board Task' };
        const doneTask = { ...makeTask('t-done-1', 'Done Board Task', 'Done'), name: 'Done Board Task' };
        const completedTask = { ...makeTask('t-comp-1', 'Completed Board Task', 'Completed'), name: 'Completed Board Task' };
        renderBoard([activeTask, doneTask, completedTask]);

        const doneCol = getColumnContainer('Done / Completed');
        expect(doneCol).toHaveTextContent('Done Board Task');
        expect(doneCol).toHaveTextContent('Completed Board Task');
    });

    it('blocks dragging directly from In progress or To do to Done / Completed and shows a warning', () => {
        const inProgressTask = { ...makeTask('t-prog-block', 'In Progress Task', 'In progress'), name: 'In Progress Task' };
        const todoTask = { ...makeTask('t-todo-block', 'To Do Task', 'To do'), name: 'To Do Task' };
        renderBoard([inProgressTask, todoTask]);

        const doneCol = getColumnContainer('Done / Completed');

        fireEvent.drop(doneCol, { dataTransfer: createDataTransfer('t-prog-block') });
        expect(onMarkDone).not.toHaveBeenCalled();
        expect(onStatusChange).not.toHaveBeenCalled();
        expect(onEdit).not.toHaveBeenCalled();
        expect(screen.getByRole('alert')).toHaveTextContent(/must go through In Review/i);

        fireEvent.drop(doneCol, { dataTransfer: createDataTransfer('t-todo-block') });
        expect(onMarkDone).not.toHaveBeenCalled();
        expect(onStatusChange).not.toHaveBeenCalled();
        expect(onEdit).not.toHaveBeenCalled();
    });
});
