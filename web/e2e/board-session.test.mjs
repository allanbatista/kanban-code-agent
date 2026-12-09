import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { JSDOM } from 'jsdom';
import { build } from 'vite';
import { buildOrquestrator } from '../../src/__tests__/_helpers/orquestrator-fixture.ts';
import { createServer } from '../../src/infrastructure/api/http-server.ts';
import { Logger } from '../../src/infrastructure/logging/logger.ts';
import { OAuthService } from '../../src/infrastructure/security/oauth.ts';

const execute = promisify(execFile);
const webRoot = fileURLToPath(new URL('../', import.meta.url));

test('abre o quadro, os detalhes e o login e mantém o perfil após os retornos OAuth e o reload', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'kanban-web-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const staticDir = join(directory, 'dist');
  await build({ root: webRoot, build: { outDir: staticDir }, logLevel: 'silent' });

  process.env.SWARM_SESSION_SECRET = randomUUID();
  delete process.env.SWARM_AUTH_TOKEN;
  const { orquestrator, cleanup } = buildOrquestrator();
  const server = createServer(orquestrator, new Logger('test', 'fatal'), { staticDir });
  t.after(async () => {
    await server.close();
    orquestrator.shutdown();
    cleanup();
  });
  const origin = await server.listen({ host: '127.0.0.1', port: 0 });
  const token = new OAuthService().createSession({ id: '73', login: 'session-user', name: null, avatarUrl: null, provider: 'github' });
  const chrome = process.env.CHROME_BIN || 'google-chrome';
  const args = [
    '--headless', '--disable-gpu', '--disable-dev-shm-usage', '--dump-dom',
    '--virtual-time-budget=3000', '--window-size=390,844',
    '--user-data-dir=' + join(directory, 'profile'),
  ];
  if (process.env.CHROME_NO_SANDBOX === '1') args.push('--no-sandbox');

  async function visit(path) {
    const { stdout } = await execute(chrome, [...args, origin + path], { timeout: 20000, maxBuffer: 4 * 1024 * 1024 });
    return new JSDOM(stdout).window.document;
  }

  const board = await visit('/');
  assert.match(board.body.textContent, /Inbox/);
  const loginLink = board.querySelector('nav a[href="/login"]');
  assert.equal(loginLink?.textContent.trim(), 'Login');
  assert.equal(loginLink.querySelector('button'), null);

  const created = await fetch(origin + '/api/tasks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: 'Verificar título da tarefa', execute: false }),
  });
  assert.equal(created.status, 201);
  const task = await created.json();
  const detail = await visit('/?task=' + encodeURIComponent(task.taskId) + '&tab=summary');
  const dialog = detail.querySelector('[role="dialog"]');
  assert.ok(dialog);
  const current = await (await fetch(origin + '/api/tasks/' + encodeURIComponent(task.taskId))).json();
  assert.equal(detail.getElementById(dialog.getAttribute('aria-labelledby'))?.textContent, current.title);
  assert.match(dialog.querySelector('[role="tab"][aria-selected="true"]')?.textContent ?? '', /Summary/);

  const login = await visit('/login');
  assert.equal(login.querySelector('h1')?.textContent, 'Kanban Code Agent');
  assert.match(Array.from(login.querySelectorAll('button'), (button) => button.textContent).join(' '), /Entrar com GitHub/);

  for (const entry of ['/login/callback#token=', '/login/callback?token=', '/?token=']) {
    const empty = await visit('/login/callback#token=invalid');
    assert.match(empty.querySelector('[role="alert"]')?.textContent ?? '', /Invalid or expired token/);
    for (const path of [entry + encodeURIComponent(token), '/']) {
      const authenticated = await visit(path);
      assert.ok(authenticated.querySelector('nav [role="img"][aria-label="session-user"]'), 'Perfil visível após callback e reload');
      assert.equal(authenticated.querySelector('nav a[href="/login"]'), null);
    }
  }

  const noToken = await visit('/login/callback');
  assert.match(noToken.querySelector('[role="alert"]')?.textContent ?? '', /Token de autenticação não recebido/);
});
