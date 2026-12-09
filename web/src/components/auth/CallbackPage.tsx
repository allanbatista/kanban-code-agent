import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { Loading } from '@/components/ui/loading';
import { useAuthStore } from '@/stores/authStore';

export function CallbackPage() {
  const { pathname, search, hash } = useLocation();
  const handleCallback = useAuthStore((s) => s.handleCallback);
  const called = useRef(false);

  useEffect(() => {
    if (called.current) return;
    called.current = true;

    const token = new URLSearchParams(hash.slice(1)).get('token') ?? new URLSearchParams(search).get('token');
    window.history.replaceState(window.history.state, '', pathname);
    if (!token) {
      window.location.replace('/login?error=' + encodeURIComponent('Token de autenticação não recebido'));
      return;
    }

    handleCallback(token);
  }, [pathname, search, hash, handleCallback]);

  return (
    <div className="flex items-center justify-center min-h-[calc(100vh-3.5rem)] px-4">
      <Loading message="Autenticando..." />
    </div>
  );
}
