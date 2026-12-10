import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createRequire } from 'node:module';
const WebSocket = createRequire(import.meta.resolve('@fastify/websocket'))('ws');

export async function openChromeSession(dir, origin) {
  const chrome = spawn(
    process.env.CHROME_BIN || 'google-chrome',
    [
      '--headless',
      ...(process.env.CHROME_NO_SANDBOX === '1' ? ['--no-sandbox'] : []),
      '--disable-dev-shm-usage',
      '--remote-debugging-port=0',
      `--user-data-dir=${join(dir, 'profile')}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  let socket;
  try {
    let stderr = '';
    const wsUrl = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        chrome.kill();
        reject(new Error('Chrome não iniciou em 10 segundos'));
      }, 10000);
      chrome.stderr.on('data', (chunk) => {
        stderr += chunk;
        const match = stderr.match(/DevTools listening on (ws:\/\/\S+)/);
        if (match) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      });
      chrome.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      chrome.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Chrome saiu: ${code} ${stderr}`));
      });
    });
    const browserHttp = wsUrl.replace('ws://', 'http://').replace(/\/devtools\/browser\/.*/, '');
    const target = await (
      await fetch(`${browserHttp}/json/new?${encodeURIComponent(origin)}`, {
        method: 'PUT',
        signal: AbortSignal.timeout(10000),
      })
    ).json();
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP não conectou em 10 segundos')), 10000);
      socket.once('open', () => {
        clearTimeout(timer);
        resolve();
      });
      socket.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });

    let sequence = 0;
    const pending = new Map();
    const rejectPending = (error) => {
      for (const item of pending.values()) item.reject(error);
      pending.clear();
    };
    socket.on('close', () => rejectPending(new Error('Conexão CDP encerrada')));
    socket.on('error', (error) => rejectPending(error));
    socket.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      }
    });
    const send = (method, params = {}) =>
      new Promise((resolve, reject) => {
        if (socket.readyState !== WebSocket.OPEN) {
          reject(new Error('Conexão CDP encerrada'));
          return;
        }
        const id = ++sequence;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`CDP ${method} excedeu 30 segundos`));
        }, 30000);
        pending.set(id, {
          resolve: (value) => {
            clearTimeout(timer);
            resolve(value);
          },
          reject: (error) => {
            clearTimeout(timer);
            reject(error);
          },
        });
        socket.send(JSON.stringify({ id, method, params }), (error) => {
          if (error) {
            const item = pending.get(id);
            pending.delete(id);
            item?.reject(error);
          }
        });
      });
    const evaluate = async (expression) => {
      const result = await send('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true,
      });
      if (result.exceptionDetails)
        throw new Error(
          result.exceptionDetails.exception?.description ?? result.exceptionDetails.text,
        );
      return result.result.value;
    };
    const wait = async (expression) => {
      const end = Date.now() + 10000;
      while (Date.now() < end) {
        if (await evaluate(expression)) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error(`Condição não observada: ${expression}`);
    };
    return {
      send,
      evaluate,
      wait,
      close: async () => {
        rejectPending(new Error('Sessão CDP encerrada'));
        socket.close();
        if (chrome.exitCode === null && chrome.signalCode === null) {
          const exited = new Promise((resolve) => chrome.once('exit', resolve));
          chrome.kill();
          await exited;
        }
      },
    };
  } catch (error) {
    socket?.terminate();
    if (chrome.pid && chrome.exitCode === null && chrome.signalCode === null) chrome.kill();
    throw error;
  }
}
