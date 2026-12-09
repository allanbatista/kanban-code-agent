import { Inbox } from 'lucide-react';
import { cn } from '@/lib/utils';

interface EmptyStateProps {
  icon?: React.ReactNode;
  title: string;
  description?: string;
  action?: React.ReactNode;
  className?: string;
}

export function EmptyState({ icon, title, description, action, className }: EmptyStateProps) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center rounded border border-dashed border-border bg-card px-6 py-12 text-center',
        className,
      )}
    >
      <div className="mb-4 text-muted-foreground">{icon ?? <Inbox className="h-8 w-8" />}</div>
      <h3 className="mb-2 text-base font-semibold text-foreground/90">{title}</h3>
      {description && (
        <p className="max-w-md text-sm leading-relaxed text-muted-foreground/70">{description}</p>
      )}
      {action && <div className="mt-6">{action}</div>}
    </div>
  );
}
