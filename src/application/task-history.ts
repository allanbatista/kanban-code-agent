import { Task, type SerializedTask, type TaskChatMessage } from '../domain/task.js';

export interface TaskChange {
  fields?: Record<string, unknown>;
  chat?: { offset: number; messages: TaskChatMessage[] };
}

/** O log guarda apenas campos alterados e novas mensagens de cada tarefa. */
export class TaskHistory {
  private readonly previous = new Map<string, { fields: Record<string, string>; chatLength: number }>();

  prepare(task: Task, created = false): { change: TaskChange; commit: () => void } {
    const previous = this.previous.get(task.taskId);
    const fields: Record<string, string> = {};
    const changes: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(task.serialize())) {
      const encoded = JSON.stringify(value);
      if (encoded !== undefined) fields[key] = encoded;
      if (!created && previous?.fields[key] !== encoded) changes[key] = value ?? null;
    }
    const offset = previous?.chatLength ?? 0;
    const chatLength = task.chat.length;
    const change: TaskChange = {
      ...(Object.keys(changes).length ? { fields: changes } : {}),
      ...(task.chat.length > offset ? { chat: { offset, messages: task.chat.slice(offset) } } : {}),
    };
    return { change, commit: () => this.previous.set(task.taskId, { fields, chatLength }) };
  }

  forget(taskId: string): void {
    this.previous.delete(taskId);
  }
}

export function applyTaskChange(task: Task, change: TaskChange): void {
  if (change.fields) {
    const fields = Object.fromEntries(Object.entries(change.fields).map(([key, value]) => [key, value ?? undefined]));
    const state: SerializedTask = { ...task.serialize(), ...fields, chat: task.chat };
    Object.assign(task, Task.fromSerialized(state));
  }
  if (change.chat) {
    const { offset, messages } = change.chat;
    task.chat.splice(offset, messages.length, ...messages);
  }
}
