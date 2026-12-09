import { useState, useRef, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useSearchParams } from 'react-router-dom';
import { MessageSquare, GitBranch, History, Table, Pencil, Check, X, ArrowUpLeft } from 'lucide-react';
import { HexColorPicker } from 'react-colorful';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { StatusBadge } from './StatusBadge';
import { ReviewRevisions } from './ReviewRevisions';
import { TaskChatPanel } from './TaskChatPanel';
import { TaskHistoryPanel } from './TaskHistoryPanel';
import { TaskSummaryPanel } from './TaskSummaryPanel';
import { WorkflowView } from '@/components/workflow/WorkflowView';
import { useKanbanStore } from '@/stores/kanbanStore';
import { TREE_COLORS, defaultTreeColor } from './TaskCard';

interface TaskDrawerProps {
  taskId: string;
  defaultTab: 'chat' | 'workflow' | 'history' | 'summary';
  onClose: () => void;
}

const TABS = [
  { value: 'chat', icon: MessageSquare, label: 'Chat' },
  { value: 'workflow', icon: GitBranch, label: 'Workflow' },
  { value: 'history', icon: History, label: 'History' },
  { value: 'summary', icon: Table, label: 'Summary' },
] as const;

export function TaskDrawer({ taskId, defaultTab, onClose }: TaskDrawerProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  const { tasks, getTaskById, setTasks, fetchTasks, familyColors, setFamilyColor, getTaskRootId, approveTask, rejectTask } = useKanbanStore();
  const task = getTaskById(taskId);

  const rootId = task ? getTaskRootId(task.id) : taskId;
  const currentColor = familyColors[rootId] ?? defaultTreeColor(rootId);

  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [colorPickerOpen, setColorPickerOpen] = useState(false);
  const [customColor, setCustomColor] = useState(currentColor);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const colorBtnRef = useRef<HTMLButtonElement>(null);
  const pickerContentRef = useRef<HTMLDivElement>(null);
  const [pickerPos, setPickerPos] = useState({ top: 0, left: 0 });

  const updatePickerPos = useCallback(() => {
    if (colorBtnRef.current) {
      const rect = colorBtnRef.current.getBoundingClientRect();
      setPickerPos({ top: rect.bottom + 8, left: rect.left });
    }
  }, []);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      const target = e.target as Node;
      if (pickerContentRef.current?.contains(target)) return;
      if (colorBtnRef.current?.contains(target)) return;
      setColorPickerOpen(false);
    }
    if (colorPickerOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [colorPickerOpen]);

  useEffect(() => {
    setCustomColor(currentColor);
  }, [currentColor]);

  const handleTabChange = (tab: string) => {
    const params = new URLSearchParams(searchParams);
    params.set('task', taskId);
    params.set('tab', tab);
    setSearchParams(params, { replace: true });
  };

  // Switch the open drawer to another task (subtask node/row or parent button),
  // keeping the current tab. Replaces the current modal in place.
  const openTask = useCallback(
    (nextTaskId: string) => {
      const params = new URLSearchParams(searchParams);
      params.set('task', nextTaskId);
      setSearchParams(params, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  const startEditing = () => {
    if (!task) return;
    setEditTitle(task.title);
    setEditing(true);
  };

  const saveTitle = () => {
    if (!task || !editTitle.trim()) return;
    setTasks(tasks.map(t => t.id === task.id ? { ...t, title: editTitle.trim() } : t));
    setEditing(false);
  };

  const cancelEditing = () => {
    setEditing(false);
    setEditTitle('');
  };

  const approveReview = async () => {
    if (!task) return;
    setReviewBusy(true);
    try {
      setReviewError(null);
      await approveTask(task.id, task.reviewCandidate, task.reviewId);
    } catch (error) {
      setReviewError(error instanceof Error ? error.message : String(error));
      await fetchTasks();
    } finally {
      setReviewBusy(false);
    }
  };

  const rejectReview = async () => {
    if (!task) return;
    const feedback = window.prompt('Feedback da rejeição');
    if (!feedback?.trim()) return;
    setReviewBusy(true);
    try {
      await rejectTask(task.id, feedback.trim());
    } finally {
      setReviewBusy(false);
    }
  };

  if (!task) {
    return (
      <Dialog open onOpenChange={() => onClose()}>
        <DialogContent aria-describedby={undefined} className="sm:max-w-lg">
          <div className="flex items-center gap-2">
            <DialogTitle className="text-sm font-medium">Task não encontrada</DialogTitle>
          </div>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open onOpenChange={() => onClose()}>
      <DialogContent
        aria-describedby={undefined}
        className="flex h-[90dvh] max-h-[1080px] min-h-0 w-[95vw] max-w-[1920px] flex-col gap-0 overflow-hidden p-0 sm:w-[90vw] sm:rounded-xl"
        closeButtonClassName="right-2 top-2 grid size-8 place-items-center"
      >
        <Tabs
          defaultValue={defaultTab}
          onValueChange={handleTabChange}
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          {/* Header: título editável + abas */}
          <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border/50 bg-background/30 px-3 py-2 backdrop-blur-sm sm:flex-nowrap sm:px-5 sm:pr-12">
            {task.parentId && (
              <Button
                size="sm"
                variant="outline"
                className="h-7 shrink-0 gap-1 px-2 text-xs"
                onClick={() => openTask(task.parentId!)}
                title={`Abrir task pai (${task.parentId})`}
              >
                <ArrowUpLeft className="h-3 w-3" />
                Task pai
              </Button>
            )}
            <div className="min-h-8 min-w-0 flex-1 content-center pr-8 sm:min-h-0 sm:pr-0">
              {editing ? (
                <div className="flex items-center gap-1.5">
                  <DialogTitle className="sr-only">{task.title}</DialogTitle>
                  <Input
                    value={editTitle}
                    onChange={e => setEditTitle(e.target.value)}
                    className="h-7 text-sm font-semibold"
                    autoFocus
                    onKeyDown={e => {
                      if (e.key === 'Enter') saveTitle();
                      if (e.key === 'Escape') cancelEditing();
                    }}
                  />
                  <Button size="icon" variant="ghost" className="h-7 w-7" onClick={saveTitle}>
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  </Button>
                  <Button size="icon" variant="ghost" className="h-7 w-7" onClick={cancelEditing}>
                    <X className="h-3.5 w-3.5 text-muted-foreground" />
                  </Button>
                </div>
              ) : (
                <div className="flex items-center gap-1.5">
                  <DialogTitle className="line-clamp-2 break-words text-sm font-semibold sm:block sm:truncate">{task.title}</DialogTitle>
                  <button
                    onClick={startEditing}
                    className="shrink-0 rounded p-0.5 text-muted-foreground/40 hover:text-muted-foreground hover:bg-muted/50 transition-colors"
                    title="Editar título"
                  >
                    <Pencil className="h-3 w-3" />
                  </button>
                  <div className="relative flex items-center">
                    <button
                      ref={colorBtnRef}
                      onClick={(e) => { e.stopPropagation(); updatePickerPos(); setColorPickerOpen(o => !o); setCustomColor(currentColor); }}
                      className="shrink-0 h-4 w-4 rounded border border-border/60 cursor-pointer hover:ring-1 hover:ring-primary/50 transition-all"
                      style={{ backgroundColor: currentColor }}
                      title="Cor da família"
                    />
                    {colorPickerOpen && createPortal(
                      <div
                        ref={pickerContentRef}
                        className="fixed z-[1000] rounded-lg border border-border/60 bg-card/95 backdrop-blur-md shadow-xl p-3 w-[220px]"
                        style={{ top: pickerPos.top, left: pickerPos.left }}
                      >
                        <HexColorPicker color={customColor} onChange={setCustomColor} className="!w-full !h-[160px]" />
                        <div className="mt-2 flex items-center gap-1.5">
                          <input
                            type="text"
                            value={customColor}
                            onChange={e => setCustomColor(e.target.value)}
                            className="flex-1 h-6 rounded border border-border/60 bg-background/50 px-2 text-[10px] font-mono"
                            placeholder="#RRGGBB"
                          />
                          <button
                            onClick={(e) => { e.stopPropagation(); setFamilyColor(rootId, customColor); setColorPickerOpen(false); }}
                            className="h-6 px-2 rounded bg-primary text-primary-foreground text-[10px] font-medium hover:bg-primary/80"
                          >
                            OK
                          </button>
                        </div>
                        <div className="mt-2 flex flex-wrap gap-1">
                          {TREE_COLORS.map(c => (
                            <button
                              key={c}
                              onClick={(e) => { e.stopPropagation(); setCustomColor(c); setFamilyColor(rootId, c); setColorPickerOpen(false); }}
                              className="h-4 w-4 rounded border border-border/40 hover:ring-1 hover:ring-primary/50 transition-all"
                              style={{ backgroundColor: c }}
                            />
                          ))}
                        </div>
                      </div>
                    , document.body)}
                  </div>
                </div>
              )}
            </div>
            <TabsList className="h-8 w-full min-w-0 p-0 sm:ml-auto sm:w-auto sm:shrink-0">
              {TABS.map(({ value, icon: Icon, label }) => (
                <TabsTrigger key={value} value={value} className="h-7 min-w-0 gap-1 px-1 text-xs sm:px-2.5 data-[state=active]:border-primary data-[state=active]:bg-primary/10">
                  <Icon className="h-3 w-3" />
                  {label}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>

          {/* Body */}
          <div className="min-h-0 flex-1 overflow-hidden">
            <TabsContent value="chat" className="h-full m-0 p-0">
              <TaskChatPanel task={task} onOpenTask={openTask} />
            </TabsContent>
            <TabsContent value="workflow" className="h-full m-0 p-0">
              <WorkflowView task={task} allTasks={tasks} onNodeClick={openTask} />
            </TabsContent>
            <TabsContent value="history" className="h-full m-0 p-0">
              <TaskHistoryPanel task={task} />
            </TabsContent>
            <TabsContent value="summary" className="h-full m-0 p-0">
              <TaskSummaryPanel task={task} onRowClick={openTask} />
            </TabsContent>
          </div>
        </Tabs>

        {task.status === 'REVIEW' && (
          <div className="space-y-1 px-5">
            <ReviewRevisions task={task} />
            {reviewError && <p role="alert" className="text-sm text-destructive">{reviewError}</p>}
          </div>
        )}

        {/* Footer: agent + status + métricas */}
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/50 bg-background/30 px-3 py-2 backdrop-blur-sm sm:flex-nowrap sm:gap-4 sm:px-5 sm:py-2.5">
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">{task.assignedTo}</span>
            <StatusBadge status={task.status} waitingReason={task.waitingReason} />
          </div>
          {task.status === 'REVIEW' && (
            <div className="ml-auto flex items-center gap-2">
              <Button size="sm" className="h-7 gap-1 px-2 text-xs text-background hover:bg-primary hover:brightness-110" onClick={approveReview} disabled={reviewBusy}>
                <Check className="h-3.5 w-3.5" />
                Aprovar
              </Button>
              <Button size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs" onClick={rejectReview} disabled={reviewBusy}>
                <X className="h-3.5 w-3.5" />
                Rejeitar
              </Button>
            </div>
          )}
          <div className="flex w-full flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] text-muted-foreground/70 sm:w-auto">
            <span>🤖 {task.runtimeConfig.agent} · {task.runtimeConfig.model} · {task.runtimeConfig.effort}</span>
            <span>📎 {task.attachments.length}</span>
            <span>📦 {task.artifacts.length}</span>
            <span>{task.metrics.tokens.total} tok · ${task.metrics.cost.toFixed(4)} · {formatDuration(task.metrics.durationMs)}</span>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${Math.floor(ms / 1000)}s`;
  const m = Math.floor(ms / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  return `${m}m ${s}s`;
}
