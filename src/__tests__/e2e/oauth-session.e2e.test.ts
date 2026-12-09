import { expect, it, vi } from 'vitest';
import { buildAndListen } from '../_helpers/e2e-server.js';
import { buildOrquestrator } from '../_helpers/orquestrator-fixture.js';

it('entrega a sessão no fragmento da tela de callback e identifica o usuário via HTTP', async ({ onTestFinished }) => {
  vi.stubEnv('OAUTH_GITHUB_CLIENT_ID', 'test-client');
  vi.stubEnv('OAUTH_GITHUB_CLIENT_SECRET', 'test-secret');
  vi.stubEnv('SWARM_AUTH_TOKEN', undefined);
  onTestFinished(() => { vi.unstubAllEnvs(); });

  const { orquestrator, cleanup } = buildOrquestrator();
  const api = await buildAndListen(orquestrator);
  onTestFinished(async () => {
    await api.close();
    orquestrator.shutdown();
    cleanup();
  });

  const http = globalThis.fetch;
  const github = vi.spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('Chamada inesperada ao provedor'))
    .mockResolvedValueOnce(Response.json({ access_token: 'test-provider-token' }))
    .mockResolvedValueOnce(Response.json({ id: 73, login: 'test-user', name: null, avatar_url: null }));
  onTestFinished(() => github.mockRestore());

  const login = await http(api.baseUrl + '/api/auth/github/login', { redirect: 'manual' });
  expect(login.status).toBe(302);
  const authorize = new URL(login.headers.get('location')!);
  expect(authorize.origin + authorize.pathname).toBe('https://github.com/login/oauth/authorize');
  const callback = new URL(authorize.searchParams.get('redirect_uri')!);
  expect(callback.href).toBe(api.baseUrl + '/api/auth/github/callback');
  callback.searchParams.set('state', authorize.searchParams.get('state')!);
  callback.searchParams.set('code', 'test-code');

  const result = await http(callback, { redirect: 'manual' });
  expect(result.status).toBe(302);
  const redirect = new URL(result.headers.get('location')!, api.baseUrl);
  expect(redirect.pathname).toBe('/login/callback');
  expect(redirect.search).toBe('');
  const token = new URLSearchParams(redirect.hash.slice(1)).get('token');
  expect(token).toBeTruthy();

  const me = await http(api.baseUrl + '/api/auth/me', { headers: { Authorization: 'Bearer ' + token } });
  expect(me.status).toBe(200);
  expect(await me.json()).toEqual({ id: '73', login: 'test-user', name: null, avatar_url: null, provider: 'github' });

  const repeated = await http(callback, { redirect: 'manual' });
  expect(repeated.status).toBe(401);
  expect(await repeated.json()).toEqual({ error: 'Invalid or expired state parameter' });
  expect(github).toHaveBeenCalledTimes(2);
});
