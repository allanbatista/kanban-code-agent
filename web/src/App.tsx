import { useEffect, useState } from 'react';
import { Outlet } from 'react-router-dom';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Navbar } from '@/components/layout/Navbar';
import { useSettingsStore } from '@/stores/settingsStore';
import { useKanbanStore } from '@/stores/kanbanStore';
import { useAuthStore } from '@/stores/authStore';
import { createWsClient } from '@/api/ws-client';
import { metadataToTask } from '@/api/adapter';

export function App() {
  const { fetchTasks, fetchAgents, setTasks } = useKanbanStore();
  const [navigationExpanded, setNavigationExpanded] = useState(false);
  const theme = useSettingsStore((s) => s.appearance.theme);
  const fetchSettings = useSettingsStore((s) => s.fetchSettings);
  const checkSession = useAuthStore((s) => s.checkSession);

  useEffect(() => {
    // Restore auth session from stored token
    checkSession();
    fetchSettings();

    // Fetch initial data
    fetchTasks();
    fetchAgents();

    // WebSocket for real-time updates
    const ws = createWsClient();

    ws.onState((stateTasks) => {
      if (Array.isArray(stateTasks)) {
        const tasks = (stateTasks as Array<Record<string, unknown>>).map((t) => metadataToTask(t));
        setTasks(tasks);
      }
    });

    ws.onStatus((connected) => {
      useKanbanStore.getState().setWsConnected(connected);
    });

    ws.onEvent((event, task) => {
      if (!event) return;
      console.debug('[board] apply', event.type, 'task=' + (event.taskId ?? '-'));
      if (event.type === 'TASK_ARCHIVED') {
        const ids =
          (event.payload?.archivedTaskIds as string[] | undefined) ??
          (event.taskId ? [event.taskId] : []);
        ids.forEach((id) => useKanbanStore.getState().removeTask(id));
        return;
      }
      if (task) useKanbanStore.getState().upsertTask(metadataToTask(task));
      if (event.type === 'SUBTASK_CREATED' && event.parentId && event.taskId) {
        useKanbanStore.getState().linkSubtask(event.parentId, event.taskId);
      }
    });

    return () => ws.close();
  }, [fetchTasks, fetchAgents, setTasks, fetchSettings]);

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const dark =
        theme.toLowerCase() === 'dark' || (theme.toLowerCase() === 'system' && media.matches);
      document.documentElement.classList.toggle('dark', dark);
      document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
    };
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [theme]);

  return (
    <TooltipProvider>
      <div className="min-h-screen bg-background text-foreground antialiased">
        <Navbar expanded={navigationExpanded} onExpandedChange={setNavigationExpanded} />
        <div className={navigationExpanded ? 'pt-14 sm:pl-56' : 'pt-14 sm:pl-16'}>
          <Outlet />
        </div>
      </div>
    </TooltipProvider>
  );
}
