import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { buildOrquestrator } from '../../src/__tests__/_helpers/orquestrator-fixture.ts';
import { createServer } from '../../src/infrastructure/api/http-server.ts';
import { Logger } from '../../src/infrastructure/logging/logger.ts';
import { openChromeSession } from './chrome-session.mjs';

const webRoot = process.env.UX_WEB_ROOT || fileURLToPath(new URL('../', import.meta.url));

test(
  'mantém contexto do projeto, foco e erro de rede na entrada visual',
  { timeout: 60000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'ux-regression-'));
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
          await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
        }
      }
    });
    const staticDir = join(dir, 'dist');
    await build({ root: webRoot, build: { outDir: staticDir }, logLevel: 'silent' });
    ({ orquestrator, cleanup } = buildOrquestrator());
    server = createServer(orquestrator, new Logger('test', 'fatal'), { staticDir });
    const origin = await server.listen({ host: '127.0.0.1', port: 0 });
    browser = await openChromeSession(dir, origin);
    const { send, evaluate, wait } = browser;
    const post = async (path, body) => {
      const response = await fetch(origin + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.ok(response.ok, `${path}: ${response.status}`);
      return response.json();
    };
    await post('/api/projects', { name: 'Alpha' });
    await post('/api/projects', { name: 'Beta' });
    const alpha = await post('/api/tasks', {
      message: 'Alpha task',
      projectIds: ['alpha'],
      execute: false,
    });
    const beta = await post('/api/tasks', {
      message: 'Beta task',
      projectIds: ['beta'],
      execute: false,
    });
    await send('Page.navigate', { url: origin + '/projects/alpha' });
    await wait(
      `Array.from(document.querySelectorAll('button')).some(b => b.textContent.includes('Abrir Kanban'))`,
    );
    await evaluate(
      `Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Abrir Kanban')).click()`,
    );
    await wait(
      `location.search.includes('project=alpha') && document.body?.textContent?.includes('Inbox') && document.body?.textContent?.includes('${alpha.taskId}')`,
    );
    await t.test('filtra as tasks do projeto', async () => {
      assert.equal(
        await evaluate(`document.body?.textContent?.includes('${beta.taskId}')`),
        false,
        'Quadro do projeto não deve mostrar tasks de outro projeto',
      );
    });
    const createSelector = `Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Nova task')) || document.querySelector('button.fixed.bottom-6')`;
    await t.test('fecha o diálogo e devolve foco ao controle de criação', async () => {
      await evaluate(`(() => { const b = ${createSelector}; b.focus(); b.click(); })()`);
      await wait(`!!document.querySelector('[role=dialog]')`);
      await send('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key: 'Escape',
        code: 'Escape',
        windowsVirtualKeyCode: 27,
      });
      await send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: 'Escape',
        code: 'Escape',
        windowsVirtualKeyCode: 27,
      });
      await wait(`!document.querySelector('[role=dialog]')`);
      await wait(`document.activeElement === (${createSelector})`);
      assert.equal(
        await evaluate(`document.activeElement === (${createSelector})`),
        true,
        'Foco retorna ao controle de criação',
      );
    });
    await t.test('mostra erro de rede no diálogo e mantém foco e mensagem', async () => {
      await evaluate(`(${createSelector}).click()`);
      await wait(`!!document.querySelector('[role=dialog] textarea')`);
      await evaluate(
        `(() => { const e = document.querySelector('[role=dialog] textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(e, 'Falha de rede'); e.dispatchEvent(new Event('input', { bubbles: true })); })()`,
      );
      await send('Network.enable');
      await send('Network.emulateNetworkConditions', {
        offline: true,
        latency: 0,
        downloadThroughput: 0,
        uploadThroughput: 0,
      });
      await evaluate(
        `(() => { const b = Array.from(document.querySelectorAll('[role=dialog] button')).find(b => b.textContent.trim() === 'Criar'); b.focus(); b.click(); })()`,
      );
      await wait(
        `document.querySelector('[role=dialog] [role=alert]')?.textContent.includes('Failed to fetch')`,
      );
      assert.equal(
        await evaluate(`document.querySelector('[role=dialog] textarea').value`),
        'Falha de rede',
      );
      assert.equal(
        await evaluate(
          `!!document.querySelector('[role=dialog]')?.contains(document.activeElement)`,
        ),
        true,
        'Foco permanece no diálogo',
      );
    });
    await send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
    await send('Page.navigate', { url: origin });
    await wait(`document.body?.textContent?.includes('Inbox')`);
    await t.test('Escape fecha somente o diálogo quando o menu está aberto', async (subtest) => {
      const hasMenu = await evaluate(`!!document.querySelector('button[aria-label="Abrir menu"]')`);
      if (!hasMenu && process.env.UX_WEB_ROOT) {
        subtest.skip('Menu lateral não existe na base');
        return;
      }
      assert.equal(hasMenu, true, 'Menu lateral deve estar disponível');
      await evaluate(`document.querySelector('button[aria-label="Abrir menu"]').click()`);
      await evaluate(`(${createSelector}).click()`);
      await wait(`!!document.querySelector('[role=dialog]')`);
      await send('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key: 'Escape',
        code: 'Escape',
        windowsVirtualKeyCode: 27,
      });
      await send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: 'Escape',
        code: 'Escape',
        windowsVirtualKeyCode: 27,
      });
      await wait(`!document.querySelector('[role=dialog]')`);
      assert.equal(
        await evaluate(
          `document.querySelector('button[aria-label="Fechar menu"]')?.getAttribute('aria-expanded')`,
        ),
        'true',
      );
      await evaluate(
        `(() => { const b = document.querySelector('button[aria-label="Arquivar tasks de Done"]'); b.focus(); b.click(); })()`,
      );
      await wait(`!!document.querySelector('[role=alertdialog]')`);
      await send('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key: 'Escape',
        code: 'Escape',
        windowsVirtualKeyCode: 27,
      });
      await send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: 'Escape',
        code: 'Escape',
        windowsVirtualKeyCode: 27,
      });
      await wait(`!document.querySelector('[role=alertdialog]')`);
      await wait(
        `document.activeElement === document.querySelector('button[aria-label="Arquivar tasks de Done"]')`,
      );
      assert.equal(
        await evaluate(
          `document.querySelector('button[aria-label="Fechar menu"]')?.getAttribute('aria-expanded')`,
        ),
        'true',
      );
    });
    await t.test('rejeita comando CDP pendente ao encerrar sessão', async () => {
      const command = send('Runtime.evaluate', {
        expression: 'new Promise(() => {})',
        awaitPromise: true,
      });
      const rejection = assert.rejects(command, /Sessão CDP encerrada/);
      await browser.close();
      await rejection;
    });
  },
);
