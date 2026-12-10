import { describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Orquestrator } from '../../application/orquestrator.js';
import type { AgentRunner } from '../../application/pi-client.js';
import { AGENTS } from '../../infrastructure/agents/index.js';
import { buildAndListen } from '../_helpers/e2e-server.js';
import { createDeps, createPiClientWithRunner, removeTestInstallation } from '../_helpers/orquestrator-fixture.js';
import { completedDecision, waitingDecision } from '../_helpers/mock-agent.js';

const projects = ['app', 'docs'];
const changes = ['feature-a', 'feature-b'];

function git(dir: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function seedRemote(dir: string, project: string): string {
  const seed = join(dir, project);
  const origin = join(dir, project + '.git');
  git(dir, 'init', '--bare', '-b', 'main', origin);
  git(dir, 'init', '-b', 'main', seed);
  git(seed, 'config', 'user.name', 'Test');
  git(seed, 'config', 'user.email', 'test@example.invalid');
  writeFileSync(join(seed, 'base'), project);
  git(seed, 'add', 'base');
  git(seed, 'commit', '-m', 'base');
  git(seed, 'push', origin, 'main');
  return origin;
}

describe('revisão Git pela API', () => {
  it('entrega por projeto exatamente os commits integrados vistos por QA, Code Reviewer e aprovação humana', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kca-review-'));
    const data = join(dir, 'data');
    const base = Object.fromEntries(projects.map((slug) => [slug, seedRemote(dir, slug)]));
    const seen: { role: string; heads: Record<string, string>; files: boolean }[] = [];
    vi.stubEnv('SWARM_EVALUATION_GATE', '1');

    const runner: AgentRunner = {
      async run(config) {
        const task = orc.tasks.get(basename(dirname(config.cwd)));
        let output = completedDecision('Entregue.');
        if (task?.assignedTo === 'Manager') {
          const children = orc.getSubtasks(task);
          const requested = children.length === 0 ? [...changes] : [];
          if (task.chat.some((m) => m.text === 'Corrigir.') && !children.some((child) => child.title === 'correction')) {
            requested.push('correction');
          }
          const ids = [];
          for (const title of requested) {
            const create = config.customTools!.find((tool) => tool.name === 'create_subtask')!;
            ids.push(JSON.parse(await create.execute({ assignedTo: 'Engineer', title, message: title })).taskId as string);
          }
          if (ids.length) output = waitingDecision([{ waitId: ids[0]!, mode: 'WAIT_ALL', taskIds: ids }]);
        } else if (task?.assignedTo === 'Engineer') {
          for (const slug of projects) writeFileSync(join(config.cwd, slug, task.title), task.title);
        } else if (task) {
          const heads = Object.fromEntries(projects.map((slug) => [slug, git(join(config.cwd, slug), 'rev-parse', 'HEAD')]));
          const files = projects.every((slug) => changes.every((file) => existsSync(join(config.cwd, slug, file))));
          seen.push({ role: task.assignedTo, heads, files });
          output = JSON.stringify({ status: 'completed', verdict: 'approved', messages: [{ type: 'text', text: 'Conferido.' }] });
        }
        return { output, stats: { cost: 0 } };
      },
    };
    const orc = new Orquestrator(createDeps(data, createPiClientWithRunner(runner), AGENTS));
    const server = await buildAndListen(orc);
    async function request(path: string, method = 'GET', body?: unknown) {
      const response = await fetch(server.baseUrl + path, {
        method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined,
      });
      return { status: response.status, body: await response.json() };
    }
    try {
      for (const slug of projects) {
        expect((await request('/api/projects', 'POST', { name: slug, slug, gitUrl: pathToFileURL(base[slug]!).href, defaultBranch: 'main' })).status).toBe(201);
        const mirror = orc.workspace.mirrorDir(slug);
        git(dir, 'clone', '--mirror', base[slug]!, mirror);
        const legacy = join(dir, 'legacy-' + slug);
        git(mirror, 'worktree', 'add', '-b', 'kca/legacy', legacy, 'main');
        writeFileSync(join(legacy, 'local'), 'preservar');
      }
      const created = await request('/api/tasks', 'POST', { message: 'Integrar as duas alterações e conferir o resultado.', projectIds: projects, execute: true });
      expect(created.status).toBe(201);
      const path = '/api/tasks/' + created.body.taskId;
      const reviewed = () => vi.waitFor(async () => {
        const response = await request(path);
        expect(response.body.status).toBe('REVIEW');
        return response.body.metadata.reviewCandidate as Record<string, string>;
      }, { timeout: 7000 });
      await vi.waitFor(() => expect(seen.length).toBeGreaterThanOrEqual(2), { timeout: 5000 });
      expect(seen.slice(0, 2).map((entry) => entry.files)).toEqual([true, true]);
      expect(seen.slice(0, 2).map((entry) => entry.role).sort()).toEqual(['Code Reviewer', 'QA']);
      const first = await reviewed();
      expect(seen.slice(-2).map((s) => s.heads)).toEqual([first, first]);

      expect((await request(path + '/reject', 'POST', { message: 'Corrigir.' })).status).toBe(200);
      const second = await reviewed();
      expect(second).not.toEqual(first);
      expect((await request(path + '/approve', 'POST', { candidate: first })).status).toBe(409);
      expect((await request(path, 'PATCH', { status: 'COMPLETED', candidate: first })).status).toBe(409);
      expect((await request(path + '/approve', 'POST')).status).toBe(409);

      const untouched = git(base.app!, 'rev-parse', 'main');
      const seed = join(dir, 'docs');
      writeFileSync(join(seed, 'external'), 'novo estado');
      git(seed, 'add', 'external');
      git(seed, 'commit', '-m', 'mudança no origin');
      git(seed, 'push', base.docs!, 'main');
      expect((await request(path + '/approve', 'POST', { candidate: second })).status).toBe(409);
      expect(git(base.app!, 'rev-parse', 'main')).toBe(untouched);
      const candidate = await reviewed();
      expect(candidate.docs).not.toBe(second.docs);
      expect(seen.slice(-2).map((s) => s.heads)).toEqual([candidate, candidate]);

      const hook = join(base.docs!, 'hooks', 'pre-receive');
      writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o700 });
      expect((await request(path + '/approve', 'POST', { candidate })).status).toBe(400);
      expect((await request(path)).body.status).toBe('REVIEW');
      expect(git(base.app!, 'rev-parse', 'main')).toBe(candidate.app);
      chmodSync(hook, 0o600);
      expect((await request(path, 'PATCH', { status: 'COMPLETED', candidate })).body.status).toBe('COMPLETED');
      for (const slug of projects) {
        expect(git(base[slug]!, 'rev-parse', 'main')).toBe(candidate[slug]);
        expect(git(base[slug]!, 'show', 'main:correction')).toBe('correction');
        const legacy = join(dir, 'legacy-' + slug);
        expect(git(legacy, 'rev-parse', 'HEAD')).toMatch(/^[a-f0-9]{40}$/);
        expect(readFileSync(join(legacy, 'local'), 'utf8')).toBe('preservar');
      }
      const published = orc.events.filter((event) => event.type === 'BRANCH_MERGED' && event.payload?.into === 'main');
      expect(published).toHaveLength(2);
    } finally {
      orc.shutdown();
      await server.close();
      removeTestInstallation(join(dir, 'data'));
      rmSync(dir, { recursive: true, force: true });
      vi.unstubAllEnvs();
    }
  }, 20000);
  it('exige nova avaliação e aprovação se os mesmos SHAs forem destinados a outra branch ou URL', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kca-review-target-'));
    const original = seedRemote(dir, 'app');
    const replacement = join(dir, 'replacement.git');
    git(dir, 'clone', '--bare', original, replacement);
    const base = git(original, 'rev-parse', 'main');
    git(original, 'branch', 'next', base);
    const seen: string[] = [];
    vi.stubEnv('SWARM_EVALUATION_GATE', '1');
    const runner: AgentRunner = { async run(config) {
      const task = orc.tasks.get(basename(dirname(config.cwd)));
      let output = completedDecision('Implementado.');
      if (task?.assignedTo === 'Manager') {
        writeFileSync(join(config.cwd, 'app', 'feature'), 'nova versão');
      } else if (task) {
        seen.push(git(join(config.cwd, 'app'), 'rev-parse', 'HEAD'));
        output = JSON.stringify({ status: 'completed', verdict: 'approved', messages: [{ type: 'text', text: 'Aprovado.' }] });
      }
      return { output, stats: { cost: 0 } };
    } };
    const orc = new Orquestrator(createDeps(join(dir, 'data'), createPiClientWithRunner(runner), AGENTS));
    const server = await buildAndListen(orc);
    const call = (path: string, method = 'GET', body?: unknown) => fetch(server.baseUrl + path, {
      method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined,
    });
    try {
      expect((await call('/api/projects', 'POST', { name: 'App', slug: 'app', gitUrl: pathToFileURL(original).href })).status).toBe(201);
      const created = await call('/api/tasks', 'POST', { message: 'Atualizar versão', projectIds: ['app'], execute: true });
      const path = '/api/tasks/' + (await created.json()).taskId;
      const review = () => vi.waitFor(async () => {
        const task = await (await call(path)).json();
        expect(task.status).toBe('REVIEW');
        return { candidate: task.metadata.reviewCandidate as Record<string, string>, reviewId: task.metadata.reviewId as string };
      }, { timeout: 7000 });
      let approval = await review();
      for (const project of [{ defaultBranch: 'next' }, { gitUrl: pathToFileURL(replacement).href, defaultBranch: 'main' }]) {
        expect((await call('/api/projects/app', 'PATCH', project)).status).toBe(200);
        expect((await call(path + '/approve', 'POST', approval)).status).toBe(409);
        const next = await review();
        expect(next.candidate).toEqual(approval.candidate);
        expect(next.reviewId).not.toBe(approval.reviewId);
        expect((await call(path + '/approve', 'POST', approval)).status).toBe(409);
        expect((await call(path + '/approve', 'POST', { candidate: next.candidate })).status).toBe(409);
        approval = next;
      }
      expect(seen).toHaveLength(6);
      expect(seen.every((sha) => sha === approval.candidate.app)).toBe(true);
      expect(git(original, 'rev-parse', 'main')).toBe(base);
      expect(git(original, 'rev-parse', 'next')).toBe(base);
      expect(git(replacement, 'rev-parse', 'main')).toBe(base);
      expect((await call(path + '/approve', 'POST', approval)).status).toBe(200);
      expect(git(replacement, 'rev-parse', 'main')).toBe(approval.candidate.app);
      expect(git(original, 'rev-parse', 'main')).toBe(base);
    } finally {
      orc.shutdown();
      await server.close();
      removeTestInstallation(join(dir, 'data'));
      rmSync(dir, { recursive: true, force: true });
      vi.unstubAllEnvs();
    }
  }, 20000);

  it('encerra erro técnico de integração após o limite, inclusive após reinício', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kca-integration-retry-'));
    const origin = seedRemote(dir, 'app');
    const data = join(dir, 'data');
    const runner: AgentRunner = { async run(config) {
      const task = orc.tasks.get(basename(dirname(config.cwd)));
      let output = completedDecision('Entregue.');
      if (task?.assignedTo === 'Manager' && !task.subtaskIds.length) {
        const create = config.customTools!.find((tool) => tool.name === 'create_subtask')!;
        const child = JSON.parse(await create.execute({ assignedTo: 'Engineer', title: 'Código', message: 'Implementar.' }));
        output = waitingDecision([{ waitId: 'code', mode: 'WAIT_ALL', taskIds: [child.taskId] }]);
      } else if (task?.assignedTo === 'Engineer') {
        const tree = join(config.cwd, 'app');
        const files = git(tree, 'write-tree');
        const commit = git(tree, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit-tree', files, '-m', 'sem ancestral');
        git(tree, 'update-ref', 'HEAD', commit);
      }
      return { output, stats: { cost: 0 } };
    } };
    const boot = () => new Orquestrator(createDeps(data, createPiClientWithRunner(runner), AGENTS));
    let orc = boot();
    let server = await buildAndListen(orc);
    try {
      orc.createProject({ name: 'App', slug: 'app', gitUrl: pathToFileURL(origin).href });
      const created = await fetch(server.baseUrl + '/api/tasks', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ message: 'Implementar', execute: true, projectIds: ['app'] }) });
      const { taskId } = await created.json();
      const retries = () => orc.events.filter((event) => event.type === 'TASK_RETRIED' && event.taskId === taskId)
        .map((event) => event.payload?.technicalRetryCount);
      await vi.waitFor(() => expect(retries()).toEqual([1]), { timeout: 4000 });
      orc.shutdown();
      await server.close();
      orc = boot();
      server = await buildAndListen(orc);
      await vi.waitFor(async () => {
        const task = await (await fetch(server.baseUrl + '/api/tasks/' + taskId)).json();
        expect(task.status).toBe('FAILED');
      }, { timeout: 10000 });
      expect(retries()).toEqual([1, 2]);
      const failures = orc.events.filter((event) => event.type === 'RUN_FAILED' && event.taskId === taskId);
      expect(failures).toHaveLength(3);
      expect(failures.every((event) => String(event.payload?.error).includes('unrelated histories'))).toBe(true);
    } finally {
      orc.shutdown();
      await server.close();
      removeTestInstallation(join(dir, 'data'));
      rmSync(dir, { recursive: true, force: true });
    }
  }, 16000);

  it('publica nos origins e preserva os branches locais, em uso ou divergentes sem checkout', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kca-private-ref-'));
    const data = join(dir, 'data');
    const remotes = Object.fromEntries(projects.map((slug) => [slug, seedRemote(dir, slug)]));
    const runner: AgentRunner = { async run(config) {
      for (const slug of projects) {
        const tree = join(config.cwd, slug);
        if (existsSync(join(tree, '.git'))) writeFileSync(join(tree, 'delivery'), 'candidato');
      }
      return { output: completedDecision('Entregue.'), stats: { cost: 0 } };
    } };
    const orc = new Orquestrator(createDeps(data, createPiClientWithRunner(runner), AGENTS));
    const server = await buildAndListen(orc);
    const post = (path: string, body: unknown) => fetch(server.baseUrl + path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    try {
      for (const slug of projects) orc.createProject({ name: slug, slug, gitUrl: pathToFileURL(remotes[slug]!).href });
      const created = await post('/api/tasks', { message: 'Entregar versão', execute: true, projectIds: projects });
      const path = '/api/tasks/' + (await created.json()).taskId;
      const approval = await vi.waitFor(async () => {
        const task = await (await fetch(server.baseUrl + path)).json();
        expect(task.status).toBe('REVIEW');
        return { reviewId: task.metadata.reviewId, candidate: task.metadata.reviewCandidate as Record<string, string> };
      }, { timeout: 5000 });
      const privateHeads: Record<string, string> = {};
      for (const slug of projects) {
        const mirror = orc.workspace.mirrorDir(slug);
        const tree = join(dir, 'private-' + slug);
        git(mirror, 'worktree', 'add', tree, 'main');
        writeFileSync(join(tree, 'private'), 'alteração privada');
        git(tree, 'add', 'private');
        git(tree, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'privado');
        privateHeads[slug] = git(tree, 'rev-parse', 'HEAD');
        if (slug === 'app') writeFileSync(join(tree, 'draft'), 'rascunho local');
        else git(mirror, 'worktree', 'remove', tree);
      }
      expect((await post(path + '/approve', approval)).status).toBe(200);
      for (const slug of projects) {
        const mirror = orc.workspace.mirrorDir(slug);
        expect(git(mirror, 'rev-parse', 'refs/heads/main')).toBe(privateHeads[slug]);
        expect(git(mirror, 'rev-parse', 'refs/remotes/origin/main')).toBe(approval.candidate[slug]);
        expect(git(remotes[slug]!, 'rev-parse', 'main')).toBe(approval.candidate[slug]);
      }
      expect(git(join(dir, 'private-app'), 'status', '--porcelain')).toBe('?? draft');
      expect(readFileSync(join(dir, 'private-app', 'draft'), 'utf8')).toBe('rascunho local');
    } finally {
      orc.shutdown();
      await server.close();
      removeTestInstallation(join(dir, 'data'));
      rmSync(dir, { recursive: true, force: true });
    }
  });

});
