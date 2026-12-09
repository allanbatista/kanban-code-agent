// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { DndContextProps, DragStartEvent, DragEndEvent } from '@dnd-kit/core';
import { KanbanBoard } from '../KanbanBoard';
import { useKanbanStore } from '@/stores/kanbanStore';
import { useProjectsStore } from '@/stores/projectsStore';
import { useSearchParams } from 'react-router-dom';
import { MOCK_TASKS } from '@/mocks/mockTasks';

// Mock react-router-dom
vi.mock('react-router-dom', () => ({
  useSearchParams: vi.fn(() => [new URLSearchParams(), vi.fn()]),
  useNavigate: vi.fn(),
}));

const drag = vi.hoisted(() => ({}) as Pick<DndContextProps, 'onDragStart' | 'onDragEnd'>);

// Mock dnd-kit
vi.mock('@dnd-kit/core', () => ({
  DndContext: ({ children, onDragStart, onDragEnd }: DndContextProps) => {
    Object.assign(drag, { onDragStart, onDragEnd });
    return <>{children}</>;
  },
  DragOverlay: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  PointerSensor: vi.fn(),
  useSensor: vi.fn(() => ({})),
  useSensors: vi.fn(() => []),
  useDroppable: vi.fn(() => ({ setNodeRef: vi.fn(), isOver: false, active: null })),
  useDndContext: vi.fn(() => ({ active: null })),
  useDraggable: vi.fn(() => ({
    attributes: {},
    listeners: {},
    setNodeRef: vi.fn(),
    transform: null,
    isDragging: false,
  })),
}));

// Mock dnd-kit sortable
vi.mock('@dnd-kit/sortable', () => ({
  useSortable: vi.fn(() => ({
    attributes: { role: 'button' },
    listeners: {},
    setNodeRef: vi.fn(),
    transform: null,
    transition: null,
    isDragging: false,
  })),
  SortableContext: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  verticalListSortingStrategy: {},
}));

vi.mock('@dnd-kit/utilities', () => ({
  CSS: { Transform: { toString: () => '' } },
}));

vi.mock('@/components/ui/button', () => ({
  Button: ({ children, onClick, className }: any) => (
    <button onClick={onClick} className={className}>
      {children}
    </button>
  ),
}));

describe('KanbanBoard (T05)', () => {
  beforeEach(() => {
    useKanbanStore.setState({
      tasks: MOCK_TASKS,
      agents: [],
      loading: false,
      error: null,
      fetchTasks: vi.fn(),
      fetchAgents: vi.fn(),
    });
  });

  it('renders loading state when loading and no tasks', () => {
    useKanbanStore.setState({ tasks: [], loading: true, error: null });
    render(<KanbanBoard />);
    expect(screen.getByText(/carregando/i)).toBeDefined();
  });

  it('renders error state', () => {
    useKanbanStore.setState({ tasks: [], loading: false, error: 'API Error' });
    const { container } = render(<KanbanBoard />);
    expect(container.textContent).toContain('Erro:');
    expect(container.textContent).toContain('API Error');
  });

  it('filtra tasks por título sem alterar os dados do quadro', () => {
    render(<KanbanBoard />);
    fireEvent.change(screen.getByLabelText('Filtrar tasks'), { target: { value: 'login' } });
    expect(screen.getByText(/Implementar login/)).toBeDefined();
    expect(useKanbanStore.getState().tasks).toEqual(MOCK_TASKS);
    fireEvent.change(screen.getByLabelText('Filtrar tasks'), {
      target: { value: 'sem correspondência' },
    });
    expect(screen.queryByText(/Implementar login/)).toBeNull();
  });

  it('mostra apenas tasks do projeto selecionado', () => {
    vi.mocked(useSearchParams).mockReturnValueOnce([new URLSearchParams('project=alpha'), vi.fn()]);
    const selected = { ...MOCK_TASKS[0]!, title: 'Task Alpha', projectIds: ['alpha'] };
    const other = { ...MOCK_TASKS[0]!, id: 'other', title: 'Task Beta', projectIds: ['beta'] };
    useKanbanStore.setState({ tasks: [selected, other] });
    useProjectsStore.setState({
      projects: [
        {
          id: 'alpha',
          slug: 'alpha',
          name: 'Alpha',
          description: '',
          defaultBranch: 'main',
          autoMerge: false,
          location: '',
          taskCount: 1,
          runningCount: 0,
          createdAt: '',
        },
      ],
      fetchProjects: vi.fn(),
    });
    render(<KanbanBoard />);
    expect(screen.getByText('Kanban / Alpha')).toBeDefined();
    expect(screen.getByText('Task Alpha')).toBeDefined();
    expect(screen.queryByText('Task Beta')).toBeNull();
  });

  it('renders board container', () => {
    const { container } = render(<KanbanBoard />);
    expect(container.textContent).toContain('Implementar login');
  });
  it('inclui o projeto e o SHA no nome acessível do cartão em revisão', () => {
    const task = {
      ...MOCK_TASKS[0]!,
      status: 'REVIEW' as const,
      reviewCandidate: { app: 'a'.repeat(40) },
    };
    useKanbanStore.setState({ tasks: [task] });
    render(<KanbanBoard />);
    expect(screen.getByRole('button', { name: /app a{8}\s*a{32}/ })).toBeDefined();
  });

  it.each(['drop-done', 'finished-card'])(
    'envia o candidato visto ao iniciar o arraste para %s',
    (destination) => {
      const first = { app: 'a'.repeat(40) };
      const task = {
        ...MOCK_TASKS[0]!,
        status: 'REVIEW' as const,
        reviewCandidate: first,
        reviewId: '1'.repeat(64),
      };
      const finished = { ...task, id: 'finished-card', status: 'COMPLETED' as const };
      const complete = vi.fn().mockResolvedValue(undefined);
      useKanbanStore.setState({ tasks: [task, finished], completeTask: complete });
      render(<KanbanBoard />);
      const active = { id: task.id };
      act(() => drag.onDragStart!({ active } as DragStartEvent));
      act(() =>
        useKanbanStore.setState({
          tasks: [
            { ...task, reviewCandidate: { app: 'b'.repeat(40) }, reviewId: '2'.repeat(64) },
            finished,
          ],
        }),
      );
      const over = {
        id: destination,
        data: {
          current: destination === finished.id ? { type: 'task', task: finished } : undefined,
        },
      };
      act(() => drag.onDragEnd!({ active, over } as DragEndEvent));
      expect(complete).toHaveBeenCalledWith(task.id, first, task.reviewId);
    },
  );

  it('mantém o cartão em revisão e atualiza os dados quando a conclusão por arraste é recusada', async () => {
    const task = {
      ...MOCK_TASKS[0]!,
      status: 'REVIEW' as const,
      reviewCandidate: { app: 'a'.repeat(40) },
    };
    const refresh = vi.fn();
    useKanbanStore.setState({
      tasks: [task],
      fetchTasks: refresh,
      completeTask: vi.fn().mockRejectedValue(new Error('A revisão enviada difere da atual.')),
    });
    render(<KanbanBoard />);
    refresh.mockClear();
    const active = { id: task.id };
    act(() => drag.onDragStart!({ active } as DragStartEvent));
    await act(async () => drag.onDragEnd!({ active, over: { id: 'drop-done' } } as DragEndEvent));
    expect(screen.getByRole('alert').textContent).toContain('difere da atual');
    expect(refresh).toHaveBeenCalled();
    expect(useKanbanStore.getState().tasks[0]?.status).toBe('REVIEW');
  });
});
