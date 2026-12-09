import type { Task } from '@/types/task';

export function ReviewRevisions({ task }: { task: Task }) {
  if (task.status !== 'REVIEW' || !task.reviewCandidate) return null;
  const projects = Object.entries(task.reviewCandidate);
  if (!projects.length) return null;

  return (
    <ul className="flex min-w-0 flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
      {projects.map(([slug, sha]) => (
        <li key={slug} className="max-w-full break-all" title={sha}>
          <span className="sr-only">Revisão de </span>{slug}{' '}
          <code>{sha.slice(0, 8)}<span className="sr-only">{sha.slice(8)}</span></code>
        </li>
      ))}
    </ul>
  );
}
