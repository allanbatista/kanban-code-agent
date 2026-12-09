import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { build } from 'vite';
import { buildOrquestrator } from '../../src/__tests__/_helpers/orquestrator-fixture.ts';
import { createServer } from '../../src/infrastructure/api/http-server.ts';
import { Logger } from '../../src/infrastructure/logging/logger.ts';
import { OAuthService } from '../../src/infrastructure/security/oauth.ts';
import { openChromeSession } from './chrome-session.mjs';

const webRoot = fileURLToPath(new URL('../', import.meta.url));

test('abre o quadro, os detalhes e o login e mantém o perfil após os retornos OAuth e o reload', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'kanban-web-'));
  let browser;
  let server;
  let orquestrator;
  let cleanup;
  t.after(async () => {
    try {
      await browser?.close();
    } finally {
      try {
        await server?.close();
      } finally {
        orquestrator?.shutdown();
        cleanup?.();
        await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
    }
  });
  const staticDir = join(directory, 'dist');
  await build({ root: webRoot, build: { outDir: staticDir }, logLevel: 'silent' });

  process.env.SWARM_SESSION_SECRET = randomUUID();
  delete process.env.SWARM_AUTH_TOKEN;
  ({ orquestrator, cleanup } = buildOrquestrator());
  server = createServer(orquestrator, new Logger('test', 'fatal'), { staticDir });
  const origin = await server.listen({ host: '127.0.0.1', port: 0 });
  const token = new OAuthService().createSession({
    id: '73',
    login: 'session-user',
    name: null,
    avatarUrl: null,
    provider: 'github',
  });
  browser = await openChromeSession(directory, origin);
  await browser.send('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: false,
  });
  async function visit(path) {
    await browser.send('Page.navigate', { url: origin + path });
    if (path === '/mobile-test.html') {
      await browser.wait(`!!document.querySelector('output')?.textContent`);
    } else if (path.startsWith('/login/callback') && path.includes('invalid')) {
      await browser.wait(`!!document.querySelector('[role=alert]')`);
    } else if (path === '/login/callback') {
      await browser.wait(`!!document.querySelector('[role=alert]')`);
    } else if (path.includes('token=')) {
      await browser.wait(`!!document.querySelector('nav [role=img]')`);
    } else if (path.includes('task=')) {
      await browser.wait(
        `!!document.querySelector('[role=dialog] [role=tab][aria-selected=true]')`,
      );
    } else if (path === '/login') {
      await browser.wait(`!!document.querySelector('h1')`);
    } else {
      await browser.wait(`document.body?.textContent?.includes('Inbox')`);
    }
    return new JSDOM(await browser.evaluate('document.documentElement.outerHTML')).window.document;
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
  const current = await (
    await fetch(origin + '/api/tasks/' + encodeURIComponent(task.taskId))
  ).json();
  assert.equal(
    detail.getElementById(dialog.getAttribute('aria-labelledby'))?.textContent,
    current.title,
  );
  assert.match(
    dialog.querySelector('[role="tab"][aria-selected="true"]')?.textContent ?? '',
    /Summary/,
  );

  // Os dois frames carregam as rotas da aplicação com a largura real do telefone.
  await writeFile(
    join(staticDir, 'mobile-test.html'),
    `<!doctype html><meta charset="utf-8">
    <iframe title="Quadro" width="320" height="740" src="/"></iframe>
    <iframe title="Detalhes" width="320" height="740" src="/?task=${encodeURIComponent(task.taskId)}"></iframe>
    <output></output>
    <script>
      const timer = setInterval(() => {
        const link = frames[0].document.querySelector('nav a[href="/login"]');
        const dialog = frames[1].document.querySelector('[role="dialog"]');
        const tab = dialog && Array.from(dialog.querySelectorAll('[role="tab"]')).find(el => el.textContent === 'Summary');
        const close = dialog && Array.from(dialog.querySelectorAll('button')).find(el => el.textContent.trim() === 'Close');
        if (!link || !tab || !close) return;
        clearInterval(timer);
        const login = link.getBoundingClientRect(), summary = tab.getBoundingClientRect(), dismiss = close.getBoundingClientRect();
        document.querySelector('output').textContent = JSON.stringify({
          width: frames[0].innerWidth,
          focusRight: login.right + 4,
          overlap: summary.left < dismiss.right && dismiss.left < summary.right &&
            summary.top < dismiss.bottom && dismiss.top < summary.bottom,
        });
      }, 25);
    </script>`,
  );
  const mobile = await visit('/mobile-test.html');
  const layout = JSON.parse(mobile.querySelector('output').textContent);
  assert.equal(layout.width, 320);
  assert.ok(
    layout.focusRight <= layout.width,
    `Foco do login termina em ${layout.focusRight}px para ${layout.width}px`,
  );
  assert.equal(layout.overlap, false, 'Fechar e Summary precisam de áreas independentes');

  const login = await visit('/login');
  assert.equal(login.querySelector('h1')?.textContent, 'Kanban Code Agent');
  assert.match(
    Array.from(login.querySelectorAll('button'), (button) => button.textContent).join(' '),
    /Entrar com GitHub/,
  );

  for (const entry of ['/login/callback#token=', '/login/callback?token=', '/?token=']) {
    const empty = await visit('/login/callback#token=invalid');
    assert.match(
      empty.querySelector('[role="alert"]')?.textContent ?? '',
      /Invalid or expired token/,
    );
    for (const path of [entry + encodeURIComponent(token), '/']) {
      let authenticated = await visit(path);
      if (path === '/') {
        await browser.wait(`!!document.querySelector('nav [role=img][aria-label="session-user"]')`);
        authenticated = new JSDOM(await browser.evaluate('document.documentElement.outerHTML'))
          .window.document;
      }
      assert.ok(
        authenticated.querySelector('nav [role="img"][aria-label="session-user"]'),
        'Perfil visível após callback e reload',
      );
      assert.equal(authenticated.querySelector('nav a[href="/login"]'), null);
    }
  }

  const noToken = await visit('/login/callback');
  assert.match(
    noToken.querySelector('[role="alert"]')?.textContent ?? '',
    /Token de autenticação não recebido/,
  );
});
