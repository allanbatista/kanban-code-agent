import { useEffect, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useKanbanStore } from '@/stores/kanbanStore';
import { useProjectsStore } from '@/stores/projectsStore';
import { useSettingsStore } from '@/stores/settingsStore';

interface CreateTaskDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnFocus?: React.RefObject<HTMLButtonElement | null>;
  initialProjectId?: string;
}

export function CreateTaskDialog({
  open,
  onOpenChange,
  returnFocus,
  initialProjectId,
}: CreateTaskDialogProps) {
  const [message, setMessage] = useState('');
  const [model, setModel] = useState('balanced');
  const [effort, setEffort] = useState('medium');
  // Seed do agent = default global dos Settings; fallback 'pi' quando não carregado.
  const [agent, setAgent] = useState(() => useSettingsStore.getState().agentDefault);
  const [projectIds, setProjectIds] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const { createTask } = useKanbanStore();
  const { projects, fetchProjects } = useProjectsStore();

  useEffect(() => {
    if (open) {
      setProjectIds(initialProjectId ? [initialProjectId] : []);
      void fetchProjects();
      // Re-seed no agent default a cada abertura (o usuário ainda pode trocar).
      setAgent(useSettingsStore.getState().agentDefault);
    }
  }, [open, fetchProjects, initialProjectId]);

  const handleCreate = async (execute: boolean) => {
    const text = message.trim();
    if (!text || submitting) return;
    const selectedProjectIds = projectIds;
    setSubmitting(true);
    setSubmitError(null);
    try {
      await createTask({
        message: text,
        runtimeConfig: { model, effort, agent },
        projectIds: selectedProjectIds,
        execute,
      });
      onOpenChange(false);
      setMessage('');
      setProjectIds([]);
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : String(error));
    } finally {
      setSubmitting(false);
    }
  };

  const toggleProject = (projectId: string) => {
    setProjectIds((current) =>
      current.includes(projectId)
        ? current.filter((id) => id !== projectId)
        : [...current, projectId],
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-xl"
        onCloseAutoFocus={(event) => {
          if (returnFocus?.current) {
            event.preventDefault();
            returnFocus.current.focus();
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>Nova Tarefa</DialogTitle>
          <DialogDescription>
            Descreva o que precisa ser feito. Um título é gerado automaticamente.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 md:grid-cols-2">
          <div className="md:col-span-2">
            <Label htmlFor="message">Mensagem</Label>
            <textarea
              id="message"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Descreva a tarefa..."
              rows={5}
              autoFocus
              className="mt-1 w-full resize-y rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            />
          </div>
          <div>
            <Label>Model</Label>
            <Select value={model} onValueChange={setModel}>
              <SelectTrigger className="mt-1">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="fast">Fast</SelectItem>
                <SelectItem value="balanced">Balanced</SelectItem>
                <SelectItem value="deep">Deep</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Effort</Label>
            <Select value={effort} onValueChange={setEffort}>
              <SelectTrigger className="mt-1">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="off">Off</SelectItem>
                <SelectItem value="low">Low</SelectItem>
                <SelectItem value="medium">Medium</SelectItem>
                <SelectItem value="high">High</SelectItem>
                <SelectItem value="xhigh">X-High</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Agent</Label>
            <Select value={agent} onValueChange={(v) => setAgent(v as typeof agent)}>
              <SelectTrigger className="mt-1">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="pi">Pi</SelectItem>
                <SelectItem value="codex">Codex</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {projects.length > 0 ? (
            <div className="md:col-span-2">
              <Label>Projetos</Label>
              <div className="mt-2 grid max-h-36 gap-2 overflow-y-auto rounded-md border border-input p-2">
                {projects.map((project) => (
                  <label key={project.id} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={projectIds.includes(project.id)}
                      onChange={() => toggleProject(project.id)}
                      className="h-4 w-4"
                    />
                    <span>{project.name}</span>
                  </label>
                ))}
              </div>
            </div>
          ) : null}
        </div>
        {submitError && (
          <p role="alert" className="text-sm text-destructive">
            {submitError}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancelar
          </Button>
          <Button
            variant="secondary"
            onClick={() => handleCreate(false)}
            disabled={!message.trim() || submitting}
          >
            Criar
          </Button>
          <Button onClick={() => handleCreate(true)} disabled={!message.trim() || submitting}>
            Criar e executar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
