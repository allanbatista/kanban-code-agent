import type { SwarmEvent } from '../domain/events.js';
import type { AgentWaitGroup } from '../domain/wait-group.js';
import {
  Task, type FailureReason, type RuntimeConfig, type SerializedTask, type TaskArtifact,
  type TaskChatMessage, type TaskMetrics, type TaskWaitingReason,
} from '../domain/task.js';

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

/** Evidências explícitas também se aplicam a eventos gravados antes das projeções incrementais. */
export function applyReviewEvidence(task: Task, event: SwarmEvent): void {
  const payload = event.payload;
  if (!payload) return;
  if ((event.type === 'TASK_REVIEW' || event.type === 'TASK_COMPLETED') && !task.parentId) {
    if (payload.candidate) Object.assign(task, { reviewCandidate: payload.candidate });
    if (typeof payload.reviewId === 'string') Object.assign(task, { reviewId: payload.reviewId });
  }
  if (event.type === 'TASK_COMPLETED' && (payload.verdict === 'approved' || payload.verdict === 'rejected')) {
    task.evaluationVerdict = payload.verdict;
  }
}

export function applyLegacyTaskEvent(task: Task, event: SwarmEvent, ledger: SwarmEvent[]): void {
  const payload = event.payload ?? {};
  switch (event.type) {
    case 'TASK_PROJECT_LINKED':
      if (Array.isArray(payload.projectIds)) {
        task.options.projectIds = [...new Set(payload.projectIds.filter((id): id is string => typeof id === 'string').map((id) => id.trim()).filter(Boolean))];
      }
      break;
    case 'TASK_UPDATED': {
      if (typeof payload.title === 'string') task.options.title = payload.title;
      if (typeof payload.assignedTo === 'string') task.options.assignedTo = payload.assignedTo;
      if (payload.runtimeConfig) task.options.runtimeConfig = payload.runtimeConfig as RuntimeConfig;
      if (payload.status === 'PENDING') {
        task.status = 'PENDING';
        task.activeRunId = undefined;
      }
      const artifact = task.artifacts.find((item) => item.path === payload.artifactPath);
      if (artifact && typeof payload.sizeBytes === 'number') artifact.sizeBytes = payload.sizeBytes;
      break;
    }
    case 'TASK_QUEUED':
      task.status = 'QUEUED';
      break;
    case 'TASK_STARTED':
      task.status = 'RUNNING';
      task.metrics.startedAt ??= event.ts;
      break;
    case 'TASK_WAITING':
      task.status = 'WAITING';
      task.waitingReason = (payload.waitingReason as TaskWaitingReason | undefined) ?? task.waitingReason ?? 'subtasks';
      if (task.waitingReason === 'validation' || task.waitingReason === 'human') task.activeRunId = undefined;
      break;
    case 'TASK_SUSPENDED':
      task.status = 'SUSPENDED';
      task.failureReason = 'human_timeout';
      task.activeRunId = undefined;
      break;
    case 'TASK_RETRIED':
    case 'TASK_RESUMED':
    case 'TASK_PAUSED':
      if (payload.manual && !task.parentId && task.assignedTo === 'inbox') task.options.assignedTo = 'Manager';
      task.status = 'PENDING';
      task.waitingReason = undefined;
      task.failureReason = undefined;
      task.activeRunId = undefined;
      if (typeof payload.retryCount === 'number') task.retryCount = payload.retryCount;
      if (typeof payload.technicalRetryCount === 'number') task.technicalRetryCount = payload.technicalRetryCount;
      break;
    case 'TASK_REVIEW':
      task.status = 'REVIEW';
      task.activeRunId = undefined;
      task.waitingReason = undefined;
      break;
    case 'TASK_COMPLETED':
    case 'TASK_FAILED':
    case 'TASK_CANCELLED':
      task.status = event.type === 'TASK_COMPLETED' ? 'COMPLETED' : event.type === 'TASK_FAILED' ? 'FAILED' : 'CANCELLED';
      task.failureReason = event.type === 'TASK_CANCELLED' ? 'cancelled_by_user' : payload.failureReason as FailureReason | undefined;
      task.waitingReason = undefined;
      task.activeRunId = undefined;
      task.metrics.finishedAt = event.ts;
      break;
    case 'ARTIFACT_CREATED': {
      const artifact = payload.artifact as TaskArtifact | undefined;
      if (artifact && !task.artifacts.some((item) => item.path === artifact.path)) task.artifacts.push(artifact);
      break;
    }
    case 'HEARTBEAT':
      if (payload.tokens) task.metrics.tokens = { ...payload.tokens as TaskMetrics['tokens'] };
      if (typeof payload.cost === 'number') task.metrics.cost = payload.cost;
      if (typeof payload.durationMs === 'number') task.metrics.durationMs = payload.durationMs;
      break;
  }

  if (event.runId) restoreLegacyRun(task, event, ledger);
  if (event.messages) {
    for (const message of event.messages) {
      const existing = task.chat.some((item) => (message.eventId && item.eventId === message.eventId) ||
        (item.ts === message.ts && item.role === message.role && item.text === message.text));
      if (!existing) task.chat.push(message);
    }
    if (['RUN_COMPLETED', 'TASK_COMPLETED', 'TASK_REVIEW', 'TASK_FAILED'].includes(event.type)) task.resultMessages = event.messages;
  }
}

function restoreLegacyRun(task: Task, event: SwarmEvent, ledger: SwarmEvent[]): void {
  const payload = event.payload ?? {};
  let run = task.runs.find((item) => item.runId === event.runId);
  if (event.type === 'RUN_STARTED' && event.runId) {
    if (!run) {
      run = { runId: event.runId, status: 'RUNNING', epoch: task.runs.length + 1, waitGroups: [], resultMessages: [], createdAt: event.ts };
      task.runs.push(run);
    }
    run.status = 'RUNNING';
    run.startedAt = event.ts;
    task.activeRunId = event.runId;
  }
  if (!run) return;
  const group = run.waitGroups.find((item) => item.waitId === event.waitId);
  switch (event.type) {
    case 'WAIT_GROUP_REGISTERED': {
      const registered = payload.group as AgentWaitGroup | undefined;
      if (registered && !group) run.waitGroups.push({ ...registered, processedEventIds: [], status: 'WAITING' });
      run.status = 'WAITING';
      task.activeRunId = event.runId;
      break;
    }
    case 'WAIT_GROUP_READY':
      if (group) group.status = payload.reason === 'TASK_FAILED' || payload.reason === 'TASK_CANCELLED' ? 'FAILED' : 'READY';
      break;
    case 'WAIT_GROUP_PROCESSED':
      if (group) {
        group.status = 'PROCESSED';
        group.processedEventIds = ledger.filter((item) => item.seq < event.seq && item.taskId && group.taskIds.includes(item.taskId) &&
          ['TASK_COMPLETED', 'TASK_FAILED', 'TASK_CANCELLED'].includes(item.type)).map((item) => item.eventId);
      }
      break;
    case 'RUN_COMPLETED':
      run.status = 'COMPLETED';
      run.completedAt = event.ts;
      if (event.messages) run.resultMessages = event.messages;
      for (const wait of run.waitGroups) wait.status = 'PROCESSED';
      if (task.activeRunId === event.runId) task.activeRunId = undefined;
      break;
    case 'RUN_FAILED':
    case 'RUN_TIMEOUT':
    case 'RUN_CANCELLED':
      run.status = event.type === 'RUN_TIMEOUT' ? 'TIMEOUT' : 'FAILED';
      run.error = typeof payload.error === 'string' ? payload.error : event.type === 'RUN_CANCELLED' ? 'cancelado' : undefined;
      run.completedAt = event.ts;
      break;
    case 'HEARTBEAT':
      if (typeof payload.epoch === 'number') run.epoch = payload.epoch;
      if (typeof payload.checkpointSeq === 'number') run.checkpointSeq = payload.checkpointSeq;
      break;
  }
}
