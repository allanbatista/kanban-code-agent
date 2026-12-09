// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { TaskDrawer } from '../TaskDrawer';
import { useKanbanStore } from '@/stores/kanbanStore';
import { MOCK_TASKS } from '@/mocks/mockTasks';

vi.mock('react-router-dom', () => ({
  useSearchParams: vi.fn(() => [new URLSearchParams(), vi.fn()]),
}));

vi.mock('react-dom', () => ({
  createPortal: (node: React.ReactNode) => node,
}));

vi.mock('@/components/ui/button', () => ({
  Button: ({ children, onClick, className }: any) => (
    <button onClick={onClick} className={className}>{children}</button>
  ),
}));

vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ children, open }: any) =>
    open ? <div data-testid="dialog">{children}</div> : null,
  DialogContent: ({ children, className }: any) => (
    <div className={className}>{children}</div>
  ),
  DialogHeader: ({ children }: any) => <div>{children}</div>,
  DialogTitle: ({ children }: any) => <h2>{children}</h2>,
  DialogDescription: ({ children }: any) => <p>{children}</p>,
}));

vi.mock('@/components/ui/input', () => ({
  Input: (props: any) => <input {...props} />,
}));

// Mock child panels
vi.mock('../TaskChatPanel', () => ({
  TaskChatPanel: () => <div>Chat Panel</div>,
}));
vi.mock('../TaskHistoryPanel', () => ({
  TaskHistoryPanel: () => <div>History Panel</div>,
}));
vi.mock('../TaskSummaryPanel', () => ({
  TaskSummaryPanel: () => <div>Summary Panel</div>,
}));
vi.mock('@/components/workflow/WorkflowView', () => ({
  WorkflowView: () => <div>Workflow View</div>,
}));

describe('TaskDrawer (T07)', () => {
  beforeEach(() => {
    useKanbanStore.setState({
      tasks: MOCK_TASKS,
      familyColors: {},
      getTaskById: (id: string) => MOCK_TASKS.find(t => t.id === id),
      getTaskRootId: (id: string) => id,
      setTasks: vi.fn(),
      setFamilyColor: vi.fn(),
    });
  });

  it('renders "not found" for invalid taskId', () => {
    useKanbanStore.setState({
      getTaskById: () => undefined,
    });
    render(
      <TaskDrawer taskId="nonexistent" defaultTab="chat" onClose={vi.fn()} />
    );
    expect(screen.getByText(/não encontrada/i)).toBeDefined();
  });

  it('renders task title', () => {
    render(
      <TaskDrawer taskId="task_001" defaultTab="chat" onClose={vi.fn()} />
    );
    expect(screen.getByText(/implementar login/i)).toBeDefined();
  });

  it('renders status badge in footer', () => {
    render(
      <TaskDrawer taskId="task_001" defaultTab="chat" onClose={vi.fn()} />
    );
    expect(screen.getByText(/executando/i)).toBeDefined();
  });

  it('renders tab navigation', () => {
    const { container } = render(
      <TaskDrawer taskId="task_001" defaultTab="chat" onClose={vi.fn()} />
    );
    const tabs = container.querySelectorAll('[role="tab"]');
    expect(tabs.length).toBeGreaterThanOrEqual(4);
    expect(tabs[0]?.textContent).toMatch(/chat/i);
  });
  it('exibe a nova revisão após 409 e só a aprova depois do segundo clique', async () => {
    const first = { ...MOCK_TASKS[0]!, status: 'REVIEW' as const, reviewCandidate: { app: 'a'.repeat(40) }, reviewId: '1'.repeat(64) };
    const next = { ...first, reviewCandidate: { app: 'b'.repeat(40) }, reviewId: '2'.repeat(64) };
    const approve = vi.fn().mockRejectedValueOnce(new Error('A revisão enviada difere da atual.')).mockResolvedValue(undefined);
    useKanbanStore.setState({
      tasks: [first],
      getTaskById: (id) => useKanbanStore.getState().tasks.find((task) => task.id === id),
      fetchTasks: async () => { useKanbanStore.setState({ tasks: [next] }); },
      approveTask: approve,
    });
    render(<TaskDrawer taskId={first.id} defaultTab="chat" onClose={vi.fn()} />);
    expect(screen.getByText(first.reviewCandidate.app.slice(0, 8))).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Aprovar' }));
    expect((await screen.findByRole('alert')).textContent).toContain('difere da atual');
    expect(await screen.findByText(next.reviewCandidate.app.slice(0, 8))).toBeDefined();
    expect(approve).toHaveBeenCalledTimes(1);
    expect(approve).toHaveBeenCalledWith(first.id, first.reviewCandidate, first.reviewId);
    fireEvent.click(screen.getByRole('button', { name: 'Aprovar' }));
    await waitFor(() => expect(approve).toHaveBeenLastCalledWith(next.id, next.reviewCandidate, next.reviewId));
  });

});
