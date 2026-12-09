import { describe, it, expect, afterEach } from 'vitest';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { GitRepo } from '../../infrastructure/git/git-repo.js';
import { gitCredentialEnv } from '../../infrastructure/security/credentials.js';

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8' }).trim();
}

describe('GitRepo', () => {
  let dir = '';

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = '';
  });

  it('covers mirror, worktree, commit, merge and cleanup', () => {
    dir = mkdtempSync(join(tmpdir(), 'kca-git-'));
    const origin = join(dir, 'origin');
    git(dir, ['init', '--initial-branch=main', origin]);
    git(origin, ['config', 'user.name', 'Test']);
    git(origin, ['config', 'user.email', 'test@example.invalid']);
    writeFileSync(join(origin, 'README.md'), 'base\n');
    git(origin, ['add', 'README.md']);
    git(origin, ['commit', '-m', 'base']);

    const repo = new GitRepo();
    const mirror = join(dir, 'repo.git');
    repo.ensureMirror(origin, mirror);
    repo.ensureMirror(origin, mirror);

    const feature = join(dir, 'feature');
    const featureResult = repo.addWorktree(mirror, feature, 'kca/task/sub', 'main');
    writeFileSync(join(feature, 'feature.txt'), 'feature\n');
    const featureSha = repo.commitAll(feature, 'feature');

    const integration = join(dir, 'integration');
    repo.addWorktree(mirror, integration, 'kca/task/integration', 'main');
    writeFileSync(join(integration, 'integration.txt'), 'integration\n');
    repo.commitAll(integration, 'integration');
    const mergedSha = repo.merge(integration, 'kca/task/sub');

    expect(featureResult.created).toBe(true);
    expect(featureResult.baseSha).toMatch(/^[0-9a-f]{40}$/);
    expect(featureSha).toMatch(/^[0-9a-f]{40}$/);
    expect(mergedSha).toMatch(/^[0-9a-f]{40}$/);
    expect(existsSync(join(integration, 'feature.txt'))).toBe(true);
    expect(existsSync(join(integration, 'integration.txt'))).toBe(true);

    repo.removeWorktree(mirror, feature);
    repo.removeWorktree(mirror, integration);
    repo.deleteBranch(mirror, 'kca/task/sub');
    repo.deleteBranch(mirror, 'kca/task/integration');
    expect(existsSync(feature)).toBe(false);
    expect(existsSync(integration)).toBe(false);
  });

  it('recupera o HEAD podado de um worktree legado sem tocar nos arquivos locais', () => {
    dir = mkdtempSync(join(tmpdir(), 'kca-git-legacy-'));
    const remote = join(dir, 'origin');
    const mirror = join(dir, 'mirror.git');
    const tree = join(dir, 'worktree');
    const branch = 'kca/antigo/feature';
    git(dir, ['init', '-b', 'main', remote]);
    const repo = new GitRepo();
    writeFileSync(join(remote, 'base'), 'base');
    repo.commitAll(remote, 'base');
    git(dir, ['clone', '--mirror', remote, mirror]);
    git(mirror, ['worktree', 'add', '-b', branch, tree, 'main']);
    writeFileSync(join(tree, 'feature'), 'commit do agente');
    const sha = repo.commitAll(tree, 'trabalho local');
    writeFileSync(join(tree, 'rascunho'), 'conteúdo ainda não commitado');
    git(mirror, ['fetch', '--prune', 'origin']);
    expect(() => git(tree, ['rev-parse', '--verify', 'HEAD'])).toThrow();

    repo.ensureMirror(remote, mirror);
    repo.addWorktree(mirror, tree, branch, 'refs/remotes/origin/main');
    expect(git(tree, ['rev-parse', 'HEAD'])).toBe(sha);
    expect(readFileSync(join(tree, 'rascunho'), 'utf8')).toBe('conteúdo ainda não commitado');
    repo.ensureMirror(remote, mirror);
    expect(git(mirror, ['rev-parse', branch])).toBe(sha);
  });

  it('push usa GIT_ASKPASS sem gravar token em git config', () => {
    dir = mkdtempSync(join(tmpdir(), 'kca-git-askpass-'));
    const gitBin = join(dir, 'git');
    const logPath = join(dir, 'git-env.json');
    writeFileSync(
      gitBin,
      [
        '#!/bin/sh',
        `printf '{"args":"%s","askpass":"%s","token":"%s"}\\n' "$*" "$GIT_ASKPASS" "$KCA_GIT_TOKEN" > "${logPath}"`,
        'exit 0',
        '',
      ].join('\n'),
    );
    chmodSync(gitBin, 0o700);

    const repo = new GitRepo({
      gitBin,
      env: gitCredentialEnv('secret-token', join(dir, 'askpass.sh')),
    });
    repo.push('/tmp/worktree');

    const log = readFileSync(logPath, 'utf-8');
    expect(log).toContain('"askpass"');
    expect(log).toContain('secret-token');
    expect(log).not.toContain('config');
  });

  it('escopa safe.directory=* via env em toda invocação (dubious ownership)', () => {
    dir = mkdtempSync(join(tmpdir(), 'kca-git-safedir-'));
    const gitBin = join(dir, 'git');
    const logPath = join(dir, 'git-env.json');
    writeFileSync(
      gitBin,
      [
        '#!/bin/sh',
        `printf '{"count":"%s","key":"%s","value":"%s"}\\n' "$GIT_CONFIG_COUNT" "$GIT_CONFIG_KEY_0" "$GIT_CONFIG_VALUE_0" > "${logPath}"`,
        'exit 0',
        '',
      ].join('\n'),
    );
    chmodSync(gitBin, 0o700);

    const repo = new GitRepo({ gitBin });
    repo.push('/tmp/worktree');

    const log = JSON.parse(readFileSync(logPath, 'utf-8'));
    expect(log.count).toBe('1');
    expect(log.key).toBe('safe.directory');
    expect(log.value).toBe('*');
  });
});
