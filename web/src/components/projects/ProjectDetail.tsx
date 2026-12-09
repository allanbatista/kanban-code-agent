import { useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { ArrowLeft, Folder, ExternalLink } from 'lucide-react';
import { useProjectsStore } from '@/stores/projectsStore';
import { useKanbanStore } from '@/stores/kanbanStore';
import { EmptyState } from '@/components/shared/EmptyState';
import { PageContainer } from '@/components/layout/PageContainer';
import { StatusBadge } from '@/components/kanban/StatusBadge';

export function ProjectDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { projects, fetchProjects } = useProjectsStore();
  const { tasks, fetchTasks } = useKanbanStore();

  useEffect(() => {
    if (projects.length === 0) fetchProjects();
    if (tasks.length === 0) fetchTasks();
  }, [fetchProjects, fetchTasks, projects.length, tasks.length]);

  const project = id ? projects.find((p) => p.id === id) : undefined;

  if (!project) {
    return (
      <PageContainer>
        <EmptyState title="Projeto não encontrado" description="O projeto solicitado não existe." />
      </PageContainer>
    );
  }

  const projectTasks = tasks.filter((t) => t.projectIds.includes(project.id));
  const runningTasks = projectTasks.filter((t) => t.status === 'RUNNING');

  return (
    <PageContainer>
      <div className="p-6 max-w-4xl mx-auto">
        <div className="mb-6 flex items-center gap-3 border-b border-border px-0 py-4">
          <Button
            aria-label="Voltar para projetos"
            variant="ghost"
            size="icon"
            onClick={() => navigate('/projects')}
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <Folder className="h-5 w-5 text-primary" />
          <div className="flex-1">
            <h1 className="text-xl font-semibold">{project.name}</h1>
            <p className="text-sm text-muted-foreground/75">
              {project.description || project.gitUrl || project.slug}
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="gap-1"
            onClick={() => navigate(`/?project=${project.id}`)}
          >
            <ExternalLink className="h-3.5 w-3.5" /> Abrir Kanban
          </Button>
        </div>

        <div className="grid gap-4 md:grid-cols-3 mb-6">
          <Card className="border-border bg-card">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm text-muted-foreground">ID</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-sm font-mono">{project.slug}</p>
            </CardContent>
          </Card>
          <Card className="border-border bg-card">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm text-muted-foreground">Total de Tasks</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-2xl font-bold">{projectTasks.length}</p>
            </CardContent>
          </Card>
          <Card className="border-border bg-card">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm text-muted-foreground">Em Execução</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-2xl font-bold text-emerald-400">{runningTasks.length}</p>
            </CardContent>
          </Card>
        </div>

        <div className="space-y-2">
          <h2 className="text-sm font-semibold text-muted-foreground/75 uppercase tracking-wider">
            Tasks Recentes
          </h2>
          {projectTasks.length === 0 ? (
            <p className="text-sm text-muted-foreground/50">Nenhuma task associada ainda.</p>
          ) : (
            projectTasks.slice(0, 10).map((task) => (
              <div
                key={task.id}
                className="flex items-center gap-3 rounded-lg border border-border bg-card px-4 py-2.5 cursor-pointer hover:border-primary/30 transition-colors"
                onClick={() => navigate(`/?task=${task.id}&tab=chat`)}
              >
                <span className="flex-1 text-sm truncate">{task.title}</span>
                <StatusBadge status={task.status} waitingReason={task.waitingReason} />
                <span className="text-xs text-muted-foreground/70">#{task.id.slice(0, 8)}</span>
              </div>
            ))
          )}
        </div>
      </div>
    </PageContainer>
  );
}
