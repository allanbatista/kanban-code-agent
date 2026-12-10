import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Workflow, Menu, LayoutDashboard, FolderOpen, Settings, Search, LogIn } from 'lucide-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useKanbanStore } from '@/stores/kanbanStore';
import { useAuthStore } from '@/stores/authStore';

const NAV_ITEMS = [
  { path: '/', label: 'Kanban', icon: LayoutDashboard },
  { path: '/projects', label: 'Projects', icon: FolderOpen },
  { path: '/settings', label: 'Settings', icon: Settings },
];

export function Navbar({
  expanded,
  onExpandedChange,
}: {
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
}) {
  const location = useLocation();
  const menuButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!expanded) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (
        event.key === 'Escape' &&
        !event.defaultPrevented &&
        !document.querySelector('[role=dialog], [role=alertdialog], [role=listbox], [role=menu]')
      ) {
        onExpandedChange(false);
        menuButton.current?.focus();
      }
    };
    window.addEventListener('keydown', closeOnEscape, true);
    return () => window.removeEventListener('keydown', closeOnEscape, true);
  }, [expanded, onExpandedChange]);
  const [commandOpen, setCommandOpen] = useState(false);
  const tasks = useKanbanStore((s) => s.tasks);
  const wsConnected = useKanbanStore((s) => s.wsConnected);
  const user = useAuthStore((s) => s.user);

  return (
    <>
      <nav
        aria-label="Navegação principal"
        className="fixed inset-x-0 top-0 z-40 flex h-14 items-center gap-2 border-b border-white/10 bg-[#172a3a] px-3 text-white sm:px-4"
      >
        <Button
          ref={menuButton}
          variant="ghost"
          size="icon"
          className="text-white hover:bg-white/10 hover:text-white"
          aria-label={expanded ? 'Fechar menu' : 'Abrir menu'}
          aria-expanded={expanded}
          aria-controls="workspace-navigation"
          onClick={() => onExpandedChange(!expanded)}
        >
          <Menu className="h-5 w-5" />
        </Button>
        <Link to="/" className="flex min-w-0 items-center gap-2 font-semibold">
          <Workflow className="h-5 w-5 shrink-0 text-[#69b7f5]" />
          <span className="truncate">Kanban Code Agent</span>
        </Link>
        <div className="flex-1" />
        <span
          className="flex items-center gap-2 text-xs text-slate-200"
          title={
            wsConnected
              ? 'Tempo real conectado (WebSocket)'
              : 'Sem conexão em tempo real (WebSocket)'
          }
        >
          <span
            className={cn('h-2 w-2 rounded-full', wsConnected ? 'bg-emerald-400' : 'bg-red-400')}
          />
          <span className="sr-only sm:not-sr-only">{wsConnected ? 'Tempo real' : 'Offline'}</span>
        </span>
        <Button
          variant="ghost"
          size="icon"
          className="text-white hover:bg-white/10 hover:text-white"
          aria-label="Buscar tasks"
          onClick={() => setCommandOpen(true)}
        >
          <Search className="h-4 w-4" />
        </Button>
        {user ? (
          <Avatar role="img" aria-label={user.login} className="h-8 w-8">
            <AvatarImage src={user.avatar_url ?? undefined} alt="" />
            <AvatarFallback>{user.login.charAt(0).toUpperCase()}</AvatarFallback>
          </Avatar>
        ) : (
          <Button
            asChild
            variant="ghost"
            size="sm"
            className="text-white hover:bg-white/10 hover:text-white"
          >
            <Link to="/login">
              <LogIn className="h-4 w-4" />
              <span className="sr-only sm:not-sr-only">Login</span>
            </Link>
          </Button>
        )}
      </nav>
      <aside
        id="workspace-navigation"
        aria-label="Áreas de trabalho"
        className={cn(
          'fixed bottom-0 left-0 top-14 z-30 border-r bg-card transition-[width,transform] duration-150',
          expanded
            ? 'w-56 translate-x-0 shadow-lg'
            : 'hidden sm:block sm:w-16 sm:translate-x-0 sm:shadow-none',
        )}
      >
        <div className="space-y-1 p-2">
          {NAV_ITEMS.map(({ path, label, icon: Icon }) => {
            const active =
              path === '/' ? location.pathname === '/' : location.pathname.startsWith(path);
            return (
              <Link
                key={path}
                to={path}
                aria-current={active ? 'page' : undefined}
                title={label}
                onClick={() => {
                  if (window.innerWidth < 640) onExpandedChange(false);
                }}
                className={cn(
                  'flex h-10 items-center gap-3 rounded px-3 text-sm',
                  active
                    ? 'bg-primary/10 font-semibold text-primary'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                )}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className={cn(!expanded && 'sm:hidden')}>{label}</span>
              </Link>
            );
          })}
        </div>
      </aside>
      <CommandDialog open={commandOpen} onOpenChange={setCommandOpen}>
        <CommandInput placeholder="Buscar tasks..." />
        <CommandList>
          <CommandEmpty>Nenhuma task encontrada.</CommandEmpty>
          <CommandGroup heading="Tasks">
            {tasks.map((task) => (
              <CommandItem
                key={task.id}
                onSelect={() => {
                  setCommandOpen(false);
                  window.location.href = `/?task=${task.id}&tab=chat`;
                }}
              >
                <span className="mr-2 text-xs text-muted-foreground">#{task.id.slice(0, 8)}</span>
                {task.title}
              </CommandItem>
            ))}
          </CommandGroup>
        </CommandList>
      </CommandDialog>
    </>
  );
}
