import { useState, useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { DndContext, DragOverlay, PointerSensor, useSensor, useSensors } from '@dnd-kit/core';
import { useProjectsStore } from '@/stores/projectsStore';
import { useKanbanStore } from '@/stores/kanbanStore';
import { useDragAndDrop } from '@/hooks/useDragAndDrop';
import { AgentColumn } from './AgentColumn';
import { TaskCard } from './TaskCard';
import { TaskDrawer } from './TaskDrawer';
import { CreateTaskDialog } from './CreateTaskDialog';
import { Button } from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogAction,
  AlertDialogCancel,
} from '@/components/ui/alert-dialog';
import { Plus } from 'lucide-react';
import type { Task } from '@/types/task';

const COLUMN_CONFIGS = [
  { id: 'inbox', name: 'Inbox', icon: 'Inbox', color: '#94a3b8' },
  { id: 'manager', name: 'Manager', icon: 'ClipboardList', color: '#f59e0b' },
  {
    id: 'produto-generic',
    name: 'Produto',
    icon: 'Puzzle',
    color: '#a78bfa',
    isMulti: true,
    topKey: 'produto',
    bottomKey: 'generic',
  },
  {
    id: 'architecture-engineer',
    name: 'Architecture',
    icon: 'Building2',
    color: '#f472b6',
    isMulti: true,
    topKey: 'architecture',
    bottomKey: 'engineer',
  },
  {
    id: 'code-reviewer-qa',
    name: 'Code Reviewer',
    icon: 'SearchCode',
    color: '#2dd4bf',
    isMulti: true,
    topKey: 'code-reviewer',
    bottomKey: 'qa',
  },
  { id: 'review', name: 'Revisão', icon: 'Eye', color: '#a78bfa' },
  { id: 'done', name: 'Done', icon: 'CheckCircle2', color: '#34d399' },
  { id: 'cancel', name: 'Cancel', icon: 'Ban', color: '#f87171' },
];

export function KanbanBoard() {
  const [searchParams, setSearchParams] = useSearchParams();
  const {
    tasks,
    agents,
    fetchTasks,
    fetchAgents,
    loading,
    error,
    moveTask,
    cancelTask,
    completeTask,
    archiveColumn,
  } = useKanbanStore();
  const createButton = useRef<HTMLButtonElement>(null);
  const archiveButton = useRef<HTMLElement | null>(null);
  const projects = useProjectsStore((s) => s.projects);
  const fetchProjects = useProjectsStore((s) => s.fetchProjects);
  const projectId = searchParams.get('project');
  const project = projects.find((item) => item.id === projectId);
  const [filter, setFilter] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [activeTask, setActiveTask] = useState<Task | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<null | 'COMPLETED' | 'CANCELLED'>(null);

  useEffect(() => {
    fetchTasks();
    fetchAgents();
    if (projectId) void fetchProjects();
  }, [fetchTasks, fetchAgents, fetchProjects, projectId]);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 12 } }));

  const { handleDragStart, handleDragEnd } = useDragAndDrop({
    onMove: (taskId, target) => {
      if (target === 'cancel') cancelTask(taskId);
      else if (target === 'done') {
        void completeTask(taskId, activeTask?.reviewCandidate, activeTask?.reviewId).catch(
          (error: Error) => {
            setReviewError(error.message);
            void fetchTasks();
          },
        );
      } else moveTask(taskId, target);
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
  const matchesFilter = (t: Task) => t.title.toLowerCase().includes(filter.toLowerCase());
  const visibleTasks = tasks.filter(
    (t) => matchesFilter(t) && (!projectId || t.projectIds.includes(projectId)),
  );
  const inAgentFlow = (t: Task) =>
    t.status !== 'COMPLETED' && t.status !== 'REVIEW' && t.status !== 'CANCELLED';
  const byAgent = (agentId: string) =>
    visibleTasks.filter((t) => t.assignedTo === agentId && inAgentFlow(t));

  const getColumnTasks = (columnId: string): Record<string, Task[]> => {
    if (columnId === 'inbox')
      return {
        top: visibleTasks.filter(
          (t) => (t.assignedTo === 'inbox' || t.assignedTo === '') && inAgentFlow(t),
        ),
      };
    if (columnId === 'manager') return { top: byAgent('manager') };
    if (columnId === 'produto-generic')
      return { top: byAgent('produto'), bottom: byAgent('generic') };
    if (columnId === 'architecture-engineer')
      return { top: byAgent('architecture'), bottom: byAgent('engineer') };
    if (columnId === 'code-reviewer-qa')
      return { top: byAgent('code-reviewer'), bottom: byAgent('qa') };
    if (columnId === 'review')
      return { top: visibleTasks.filter((t) => t.status === 'REVIEW' && !t.parentId) };
    if (columnId === 'done')
      return { top: visibleTasks.filter((t) => t.status === 'COMPLETED' && !t.parentId) };
    if (columnId === 'cancel')
      return { top: visibleTasks.filter((t) => t.status === 'CANCELLED' && !t.parentId) };
    return { top: [] };
  };

  return (
    <>
      <DndContext
        sensors={sensors}
        onDragStart={(event) => {
          setReviewError(null);
          handleDragStart(event);
          const task = tasks.find((t) => t.id === event.active.id);
          if (task) setActiveTask(task);
        }}
        onDragEnd={(event) => {
          handleDragEnd(event);
          setActiveTask(null);
        }}
      >
        <div className="flex h-[calc(100vh-3.5rem)] flex-col">
          <header className="shrink-0 border-b bg-card px-4 py-4 sm:px-6">
            <p className="text-xs text-muted-foreground">Kanban Code Agent / Workspace</p>
            <h1 className="mt-1 text-xl font-semibold">
              {projectId ? `Kanban / ${project?.name ?? projectId}` : 'Kanban'}
            </h1>
            {projectId && !project && (
              <p className="text-sm text-muted-foreground">
                Projeto não encontrado ou indisponível.
              </p>
            )}
            {projectId && (
              <Button
                variant="link"
                className="h-auto px-0"
                onClick={() => {
                  const params = new URLSearchParams(searchParams);
                  params.delete('project');
                  setSearchParams(params);
                }}
              >
                Mostrar todas as tasks
              </Button>
            )}
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <Button ref={createButton} onClick={() => setCreateOpen(true)}>
                <Plus className="h-4 w-4" /> Nova task
              </Button>
              <input
                aria-label="Filtrar tasks"
                placeholder="Filtrar tasks"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                className="h-9 w-52 rounded border bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </div>
          </header>
          {projectId && visibleTasks.length === 0 && !loading && (
            <p className="px-4 py-2 text-sm text-muted-foreground">
              Nenhuma task encontrada neste projeto.
            </p>
          )}
          {reviewError && (
            <p role="alert" className="relative z-10 shrink-0 px-4 py-2 text-sm text-destructive">
              {reviewError}
            </p>
          )}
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
                    const topAgent = agents.find((a) => a.id === col.topKey);
                    const bottomAgent = agents.find((a) => a.id === col.bottomKey);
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
                  const agent = agents.find((a) => a.id === col.id);
                  return (
                    <AgentColumn
                      key={col.id}
                      id={col.id}
                      name={col.name}
                      icon={agent?.icon ?? col.icon}
                      color={agent?.color ?? col.color}
                      tasks={columnTasks.top ?? []}
                      onArchive={
                        col.id === 'done'
                          ? () => {
                              archiveButton.current = document.activeElement as HTMLElement;
                              setArchiveTarget('COMPLETED');
                            }
                          : col.id === 'cancel'
                            ? () => {
                                archiveButton.current = document.activeElement as HTMLElement;
                                setArchiveTarget('CANCELLED');
                              }
                            : undefined
                      }
                    />
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <DragOverlay>{activeTask ? <TaskCard task={activeTask} /> : null}</DragOverlay>
      </DndContext>

      <CreateTaskDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        returnFocus={createButton}
        initialProjectId={project?.id}
      />

      <AlertDialog
        open={archiveTarget !== null}
        onOpenChange={(open) => {
          if (!open) setArchiveTarget(null);
        }}
      >
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            if (archiveButton.current) {
              event.preventDefault();
              archiveButton.current.focus();
            }
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>Arquivar tasks</AlertDialogTitle>
            <AlertDialogDescription>
              Esta ação arquiva todas as tasks desta coluna, inclusive as que não aparecem nos
              filtros. Deseja continuar?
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
