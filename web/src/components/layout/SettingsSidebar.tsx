import { cn } from '@/lib/utils';
import type { SettingsSection } from '@/types/settings';

const SECTIONS: { id: SettingsSection; label: string }[] = [
  { id: 'appearance', label: 'Aparência' },
  { id: 'providers', label: 'Providers' },
  { id: 'advanced', label: 'Advanced' },
];

interface SettingsSidebarProps {
  active: SettingsSection;
  onChange: (section: SettingsSection) => void;
}

export function SettingsSidebar({ active, onChange }: SettingsSidebarProps) {
  return (
    <aside className="shrink-0 border-b bg-card sm:w-56 sm:border-b-0 sm:border-r">
      <nav className="flex gap-1 overflow-x-auto p-2 sm:block sm:space-y-1 sm:p-4">
        {SECTIONS.map((section) => (
          <button
            key={section.id}
            onClick={() => onChange(section.id)}
            className={cn(
              'shrink-0 text-left px-3 py-2 sm:w-full rounded-md text-sm transition-colors',
              active === section.id
                ? 'bg-secondary text-foreground font-medium'
                : 'text-muted-foreground hover:text-foreground hover:bg-secondary/50',
            )}
          >
            {section.label}
          </button>
        ))}
      </nav>
    </aside>
  );
}
