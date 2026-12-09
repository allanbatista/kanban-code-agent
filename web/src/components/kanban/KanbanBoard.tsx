import { useState, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { DndContext, DragOverlay, PointerSensor, useSensor, useSensors } from '@dnd-kit/core';
import { useKanbanStore } from '@/stores/kanbanStore';
import { useDragAndDrop } from '@/hooks/useDragAndDrop';
import { AgentColumn } from './AgentColumn';
import { TaskCard } from './TaskCard';
import { TaskDrawer } from './TaskDrawer';
import { CreateTaskDialog } from './CreateTaskDialog';
import { Button } from '@/components/ui/button';
import {
  AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogFooter,
  AlertDialogTitle, AlertDialogDescription, AlertDialogAction, AlertDialogCancel,
} from '@/components/ui/alert-dialog';
import { Plus } from 'lucide-react';
import type { Task } from '@/types/task';

const COLUMN_CONFIGS = [
  { id: 'inbox', name: 'Inbox', icon: 'Inbox', color: '#94a3b8' },
  { id: 'manager', name: 'Manager', icon: 'ClipboardList', color: '#f59e0b' },
  { id: 'produto-generic', name: 'Produto', icon: 'Puzzle', color: '#a78bfa', isMulti: true, topKey: 'produto', bottomKey: 'generic' },
  { id: 'architecture-engineer', name: 'Architecture', icon: 'Building2', color: '#f472b6', isMulti: true, topKey: 'architecture', bottomKey: 'engineer' },
  { id: 'code-reviewer-qa', name: 'Code Reviewer', icon: 'SearchCode', color: '#2dd4bf', isMulti: true, topKey: 'code-reviewer', bottomKey: 'qa' },
  { id: 'review', name: 'Revisão', icon: 'Eye', color: '#a78bfa' },
  { id: 'done', name: 'Done', icon: 'CheckCircle2', color: '#34d399' },
  { id: 'cancel', name: 'Cancel', icon: 'Ban', color: '#f87171' },
];

export function KanbanBoard() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { tasks, agents, fetchTasks, fetchAgents, loading, error, moveTask, cancelTask, completeTask, archiveColumn } = useKanbanStore();
  const [createOpen, setCreateOpen] = useState(false);
  const [activeTask, setActiveTask] = useState<Task | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<null | 'COMPLETED' | 'CANCELLED'>(null);

  useEffect(() => {
    fetchTasks();
    fetchAgents();
  }, [fetchTasks, fetchAgents]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 12 } })
  );

  const { handleDragStart, handleDragEnd } = useDragAndDrop({
    onMove: (taskId, target) => {
      if (target === 'cancel') cancelTask(taskId);
      else if (target === 'done') {
        void completeTask(taskId, activeTask?.reviewCandidate, activeTask?.reviewId).catch((error: Error) => {
          setReviewError(error.message);
          void fetchTasks();
        });
      }
      else moveTask(taskId, target);
    },
  });

  const openTaskId = searchParams.get('task');
  const openTab = searchParams.get('tab') as 'chat' | 'workflow' | 'history' | 'summary' | null;

  const handleCloseDrawer = () => {
    const params = new URLSearchParams(searchParams);
    params.delete('task');
    params.delete('tab');
    setSearchParams(params, { replace: true });
  };

  // Agent columns only show work in progress. REVIEW/COMPLETED/CANCELLED have
  // their own columns, so they must not also appear under their agent (a REVIEW
  // task stays assignedTo 'manager', which otherwise duplicates it).
  const inAgentFlow = (t: Task) =>
    t.status !== 'COMPLETED' && t.status !== 'REVIEW' && t.status !== 'CANCELLED';
  const byAgent = (agentId: string) =>
    tasks.filter(t => t.assignedTo === agentId && inAgentFlow(t));

  const getColumnTasks = (columnId: string): Record<string, Task[]> => {
    if (columnId === 'inbox') return { top: tasks.filter(t => (t.assignedTo === 'inbox' || t.assignedTo === '') && inAgentFlow(t)) };
    if (columnId === 'manager') return { top: byAgent('manager') };
    if (columnId === 'produto-generic') return { top: byAgent('produto'), bottom: byAgent('generic') };
    if (columnId === 'architecture-engineer') return { top: byAgent('architecture'), bottom: byAgent('engineer') };
    if (columnId === 'code-reviewer-qa') return { top: byAgent('code-reviewer'), bottom: byAgent('qa') };
    if (columnId === 'review') return { top: tasks.filter(t => t.status === 'REVIEW' && !t.parentId) };
    if (columnId === 'done') return { top: tasks.filter(t => t.status === 'COMPLETED' && !t.parentId) };
    if (columnId === 'cancel') return { top: tasks.filter(t => t.status === 'CANCELLED' && !t.parentId) };
    return { top: [] };
  };

  return (
    <>
      <DndContext
        sensors={sensors}
        onDragStart={(event) => {
          setReviewError(null);
          handleDragStart(event);
          const task = tasks.find(t => t.id === event.active.id);
          if (task) setActiveTask(task);
        }}
        onDragEnd={(event) => {
          handleDragEnd(event);
          setActiveTask(null);
        }}
      >
        <div className="flex h-screen flex-col pt-14 bg-[radial-gradient(circle_at_top,rgba(124,124,255,0.06),transparent_34%)]">
          {reviewError && <p role="alert" className="relative z-10 shrink-0 px-4 py-2 text-sm text-destructive">{reviewError}</p>}
          <div className="min-h-0 w-full flex-1 overflow-x-auto overflow-y-hidden">
            {loading && tasks.length === 0 ? (
              <div className="flex h-full w-full items-center justify-center">
                <p className="text-sm text-muted-foreground">Carregando tasks...</p>
              </div>
            ) : error ? (
              <div className="flex h-full w-full items-center justify-center">
                <p className="text-sm text-red-400">Erro: {error}</p>
              </div>
            ) : (
            <div className="flex h-full min-w-max items-stretch gap-4 p-4">
              {COLUMN_CONFIGS.map((col) => {
                const columnTasks = getColumnTasks(col.id);
                if (col.isMulti && 'topKey' in col && 'bottomKey' in col) {
                  const topAgent = agents.find(a => a.id === col.topKey);
                  const bottomAgent = agents.find(a => a.id === col.bottomKey);
                  return (
                    <AgentColumn
                      key={col.id}
                      id={col.id}
                      name={col.name}
                      icon={topAgent?.icon ?? col.icon}
                      color={topAgent?.color ?? col.color}
                      tasks={columnTasks.top ?? []}
                      isMulti
                      subAgentName={bottomAgent?.name ?? col.bottomKey ?? ''}
                      subAgentColor={bottomAgent?.color ?? col.color}
                      subAgentTasks={columnTasks.bottom ?? []}
                    />
                  );
                }
                const agent = agents.find(a => a.id === col.id);
                return (
                  <AgentColumn
                    key={col.id}
                    id={col.id}
                    name={col.name}
                    icon={agent?.icon ?? col.icon}
                    color={agent?.color ?? col.color}
                    tasks={columnTasks.top ?? []}
                    onArchive={
                      col.id === 'done' ? () => setArchiveTarget('COMPLETED')
                      : col.id === 'cancel' ? () => setArchiveTarget('CANCELLED')
                      : undefined
                    }
                  />
                );
              })}
            </div>
            )}
          </div>
        </div>

        <DragOverlay>
          {activeTask ? <TaskCard task={activeTask} /> : null}
        </DragOverlay>
      </DndContext>

      <Button
        className="fixed bottom-6 right-6 z-30 h-14 w-14 rounded-full border border-primary/20 bg-primary/90 shadow-lg shadow-primary/20 backdrop-blur-sm transition-all duration-300 hover:bg-primary hover:shadow-xl hover:shadow-primary/30"
        onClick={() => setCreateOpen(true)}
      >
        <Plus className="h-6 w-6" />
      </Button>

      <CreateTaskDialog open={createOpen} onOpenChange={setCreateOpen} />

      <AlertDialog open={archiveTarget !== null} onOpenChange={(open) => { if (!open) setArchiveTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Arquivar tasks</AlertDialogTitle>
            <AlertDialogDescription>
              Esta ação arquiva todas as tasks desta coluna. Deseja continuar?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (archiveTarget) archiveColumn(archiveTarget);
                setArchiveTarget(null);
              }}
            >
              Arquivar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {openTaskId && (
        <TaskDrawer
          taskId={openTaskId}
          defaultTab={openTab ?? 'chat'}
          onClose={handleCloseDrawer}
        />
      )}
    </>
  );
}
