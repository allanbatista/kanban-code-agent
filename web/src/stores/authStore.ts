import { create } from 'zustand';
import { api } from '@/api/client';
import type { ApiUserProfile } from '@/types/api';

const AUTH_TOKEN_KEY = 'swarm_auth_token';

interface AuthState {
  user: ApiUserProfile | null;
  token: string | null;
  loading: boolean;
  login: (provider: string) => void;
  handleCallback: (token: string) => Promise<void>;
  logout: () => Promise<void>;
  checkSession: () => Promise<void>;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  token: localStorage.getItem(AUTH_TOKEN_KEY),
  loading: false,

  login: (provider: string) => {
    const url = api.authLogin(provider);
    window.location.href = url;
  },

  handleCallback: async (token: string) => {
    set({ loading: true, token });
    try {
      const user = await api.authMe(token);
      localStorage.setItem(AUTH_TOKEN_KEY, token);
      set({ user, loading: false });
      window.location.replace('/');
    } catch (err) {
      localStorage.removeItem(AUTH_TOKEN_KEY);
      set({ token: null, user: null, loading: false });
      const message = err instanceof Error ? err.message : 'Falha na autenticação';
      window.location.replace('/login?error=' + encodeURIComponent(message));
    }
  },

  logout: async () => {
    try {
      await api.authLogout();
    } catch {
      // Ignore errors on logout — clear local state regardless
    }
    localStorage.removeItem(AUTH_TOKEN_KEY);
    set({ user: null, token: null });
  },

  checkSession: async () => {
    if (get().loading) return;
    const storedToken = localStorage.getItem(AUTH_TOKEN_KEY);
    if (!storedToken) {
      set({ user: null, token: null });
      return;
    }
    set({ loading: true, token: storedToken });
    try {
      const user = await api.authMe(storedToken);
      if (get().token === storedToken) set({ user, loading: false });
    } catch {
      if (get().token !== storedToken) return;
      localStorage.removeItem(AUTH_TOKEN_KEY);
      set({ user: null, token: null, loading: false });
    }
  },
}));
