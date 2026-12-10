import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { TaskEffect } from '../persistence/task-store.js';
import { PathSandbox } from './sandbox.js';

type FileEffect = Extract<TaskEffect, { kind: 'file' }>;

function segment(name: string): string {
  if (!name || name === '.' || name === '..' || /[/\\\0]/.test(name)) {
    throw new Error('Nome de arquivo ou diretório inválido');
  }
  return name;
}

export function taskFilesPath(taskId: string, kind: 'attachment' | 'artifact', name?: string): string {
  const directory = join('.kanban', segment(taskId), kind === 'artifact' ? 'artifacts' : 'attachments');
  return name === undefined ? directory : join(directory, segment(name));
}

export function attachmentInput(taskId: string, originalName: string, content: Buffer) {
  const name = segment(basename(originalName) || 'arquivo');
  const id = randomUUID();
  const storedName = `${id}_${name}`;
  const path = taskFilesPath(taskId, 'attachment', storedName);
  const effect: FileEffect = {
    kind: 'file', fileKind: 'attachment', taskId, name: storedName, originalName: name,
    id, path, mediaType: 'application/octet-stream', content,
  };
  return { ref: { id, originalName: name, path, sizeBytes: content.byteLength }, effect };
}

export class TaskWorkspace {
  readonly directory: string;
  private readonly sandbox: PathSandbox;

  constructor(data: PathSandbox, installationId: string) {
    this.directory = data.resolveSubpath('.swarm-runtime', segment(installationId));
    this.sandbox = new PathSandbox(this.directory);
  }

  taskDir(taskId: string): string {
    return this.sandbox.resolveSubpath('tasks', segment(taskId));
  }

  cwd(taskId: string): string {
    return this.sandbox.resolveSubpath('tasks', segment(taskId), 'workspace');
  }

  projectDir(taskId: string, slug: string): string {
    return this.sandbox.resolveSubpath('tasks', segment(taskId), 'workspace', segment(slug));
  }

  mirrorDir(slug: string): string {
    return this.sandbox.resolveSubpath('projects', segment(slug), 'repo.git');
  }

  removeProject(slug: string): void {
    rmSync(this.sandbox.resolveSubpath('projects', segment(slug)), { recursive: true, force: true });
  }

  removeTask(taskId: string): void {
    rmSync(this.taskDir(taskId), { recursive: true, force: true });
  }

  prepare(taskId: string): void {
    const cwd = this.cwd(taskId);
    mkdirSync(cwd, { recursive: true });
    // Só a pasta do material gerenciado é reconstruída; os checkouts vivem ao lado dela.
    rmSync(join(cwd, '.kanban'), { recursive: true, force: true });
    for (const kind of ['attachment', 'artifact'] as const) {
      mkdirSync(join(cwd, taskFilesPath(taskId, kind)), { recursive: true });
    }
  }

  writeFile(taskId: string, owner: string, kind: 'attachment' | 'artifact', name: string, content: Uint8Array): void {
    const target = this.sandbox.resolveSubpath('tasks', segment(taskId), 'workspace', taskFilesPath(owner, kind, name));
    mkdirSync(dirname(target), { recursive: true });
    const temp = join(dirname(target), randomUUID() + '.tmp');
    try {
      writeFileSync(temp, content, { flag: 'wx', mode: 0o600 });
      renameSync(temp, target);
    } finally {
      if (existsSync(temp)) rmSync(temp);
    }
  }
}
