import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { redactSecrets } from '../security/credentials.js';

export class GitConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GitConflictError';
  }
}

export interface WorktreeResult {
  branch: string;
  baseSha: string;
  created: boolean;
}

export interface GitRepoOptions {
  gitBin?: string;
  env?: NodeJS.ProcessEnv;
}

export class GitRepo {
  private readonly gitBin: string;
  private readonly env: NodeJS.ProcessEnv;

  constructor(options: string | GitRepoOptions = 'git') {
    if (typeof options === 'string') {
      this.gitBin = options;
      this.env = {};
    } else {
      this.gitBin = options.gitBin ?? 'git';
      this.env = options.env ?? {};
    }
  }

  ensureMirror(gitUrl: string, mirrorDir: string): void {
    if (existsSync(mirrorDir)) {
      this.git([`--git-dir=${mirrorDir}`, 'remote', 'set-url', 'origin', gitUrl]);
    } else {
      this.git(['clone', '--bare', gitUrl, mirrorDir]);
    }
    this.fetch(mirrorDir);
  }

  fetch(mirrorDir: string): void {
    // Migra também mirrors antigos antes do primeiro prune. Apenas refs remotas
    // pertencem ao fetch. Os branches locais continuam presos aos seus worktrees.
    const repository = `--git-dir=${mirrorDir}`;
    this.git([repository, 'config', '--replace-all', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*']);
    this.git([repository, 'config', 'remote.origin.mirror', 'false']);
    this.git([repository, 'fetch', '--prune', 'origin']);
  }

  addWorktree(mirrorDir: string, worktreeDir: string, branch: string, startPoint: string, recordedHead?: string): WorktreeResult {
    const baseSha = this.revParse(mirrorDir, startPoint);
    const repository = `--git-dir=${mirrorDir}`;
    const ref = `refs/heads/${branch}`;
    const head = this.git([repository, 'rev-parse', '--verify', '--quiet', ref], { ignoreError: true }).trim();
    if (existsSync(worktreeDir)) {
      const currentRef = this.git(['-C', worktreeDir, 'symbolic-ref', 'HEAD']).trim();
      if (currentRef !== ref) throw new Error(`Worktree ${worktreeDir} aponta para ${currentRef}, esperado ${ref}`);
      if (!head) {
        // O prune legado podia apagar o branch em uso. O reflog de HEAD do
        // worktree preserva inclusive commits feitos diretamente pelo agente.
        const reflog = this.git(['-C', worktreeDir, 'rev-parse', '--git-path', 'logs/HEAD']).trim();
        const lastLine = existsSync(reflog) ? readFileSync(reflog, 'utf8').trimEnd().split('\n').at(-1) : undefined;
        const recovered = lastLine?.split(' ')[1] || recordedHead;
        if (!recovered) throw new Error(`Sem revisão registrada para recuperar o worktree ${branch}`);
        this.git([repository, 'update-ref', ref, this.revParse(mirrorDir, `${recovered}^{commit}`), '']);
      }
      return { branch, baseSha, created: false };
    }
    const checkout = head ? [worktreeDir, branch] : ['-b', branch, worktreeDir, recordedHead ?? baseSha];
    this.git([repository, 'worktree', 'add', ...checkout]);
    return { branch, baseSha: this.head(worktreeDir), created: true };
  }

  removeWorktree(mirrorDir: string, worktreeDir: string): void {
    if (!existsSync(worktreeDir)) return;
    this.git([`--git-dir=${mirrorDir}`, 'worktree', 'remove', '--force', worktreeDir]);
  }

  deleteBranch(mirrorDir: string, branch: string): void {
    try {
      this.git([`--git-dir=${mirrorDir}`, 'branch', '-D', branch]);
    } catch {
      // Branch can already be gone after a manual cleanup.
    }
  }

  commitAll(worktreeDir: string, message: string): string {
    this.git(['-C', worktreeDir, 'config', 'user.name', 'Kanban Code Agent']);
    this.git(['-C', worktreeDir, 'config', 'user.email', 'kca@example.invalid']);
    this.git(['-C', worktreeDir, 'add', '-A']);
    if (this.hasChanges(worktreeDir) || this.merging(worktreeDir)) {
      this.git(['-C', worktreeDir, 'commit', '-m', message]);
    }
    return this.git(['-C', worktreeDir, 'rev-parse', 'HEAD']).trim();
  }

  hasChanges(worktreeDir: string): boolean {
    return Boolean(this.git(['-C', worktreeDir, 'status', '--porcelain']).trim());
  }

  merging(worktreeDir: string): boolean {
    return Boolean(this.git(['-C', worktreeDir, 'rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], { ignoreError: true }).trim());
  }

  hasUnmergedFiles(worktreeDir: string): boolean {
    return Boolean(this.git(['-C', worktreeDir, 'ls-files', '--unmerged']).trim());
  }

  merge(worktreeDir: string, ref: string, keepConflict = false): string {
    try {
      this.git(['-C', worktreeDir, 'merge', '--no-edit', ref]);
      return this.git(['-C', worktreeDir, 'rev-parse', 'HEAD']).trim();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Git merge failed';
      if (this.hasUnmergedFiles(worktreeDir)) {
        if (!keepConflict) this.git(['-C', worktreeDir, 'merge', '--abort']);
        throw new GitConflictError(message);
      }
      throw error;
    }
  }

  push(worktreeDir: string, remote = 'origin', ref = 'HEAD'): void {
    // Clones --mirror legados podem manter remote.<remote>.mirror=true
    // e faz o git recusar refspecs ("--mirror can't be combined with refspecs").
    // Desligamos o modo mirror só nesta invocação para publicar um ref específico.
    this.git(['-C', worktreeDir, '-c', `remote.${remote}.mirror=false`, 'push', remote, ref]);
  }

  head(worktreeDir: string): string {
    return this.git(['-C', worktreeDir, 'rev-parse', 'HEAD']).trim();
  }

  revParse(mirrorDir: string, ref: string): string {
    return this.git([`--git-dir=${mirrorDir}`, 'rev-parse', ref]).trim();
  }

  contains(mirrorDir: string, candidate: string, ancestor: string): boolean {
    return !this.git([`--git-dir=${mirrorDir}`, 'rev-list', '-1', ancestor, '--not', candidate]).trim();
  }

  publish(mirrorDir: string, gitUrl: string, branch: string, sha: string): void {
    const ref = `refs/heads/${branch}`;
    this.git([`--git-dir=${mirrorDir}`, 'push', '--', gitUrl, `${sha}:${ref}`]);
    this.git([`--git-dir=${mirrorDir}`, 'update-ref', `refs/remotes/origin/${branch}`, sha]);
  }

  private git(args: string[], options: { ignoreError?: boolean } = {}): string {
    try {
      return execFileSync(this.gitBin, args, {
        encoding: 'utf-8',
        env: {
          ...process.env,
          ...this.env,
          // kca roda git só em paths que o próprio kca gerencia (mirrors/worktrees),
          // então escopamos safe.directory=* via env — evita "dubious ownership" quando
          // o container roda como root e os repos pertencem a outro uid. Sem gitconfig global.
          GIT_CONFIG_COUNT: '1',
          GIT_CONFIG_KEY_0: 'safe.directory',
          GIT_CONFIG_VALUE_0: '*',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      if (options.ignoreError) return '';
      const message = error instanceof Error ? error.message : String(error);
      const stderr = typeof (error as { stderr?: unknown }).stderr === 'string'
        ? (error as { stderr: string }).stderr
        : Buffer.isBuffer((error as { stderr?: unknown }).stderr)
          ? ((error as { stderr: Buffer }).stderr).toString('utf-8')
          : '';
      throw new Error(redactSecrets([message, stderr.trim()].filter(Boolean).join('\n'), { ...process.env, ...this.env }));
    }
  }
}
