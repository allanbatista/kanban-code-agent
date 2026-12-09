import { cn } from '@/lib/utils';

interface PageContainerProps {
  children: React.ReactNode;
  className?: string;
}

export function PageContainer({ children, className }: PageContainerProps) {
  return <main className={cn('min-h-[calc(100vh-3.5rem)]', className)}>{children}</main>;
}
