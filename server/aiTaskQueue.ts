import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

type TaskState = 'queued' | 'running' | 'succeeded' | 'failed';
export type AiTask<T = unknown, R = unknown> = {
  id: string;
  requestId: string;
  type: string;
  owner: string;
  state: TaskState;
  stage: string;
  message: string;
  attempts: number;
  createdAt: string;
  updatedAt: string;
  error?: string;
  result?: R;
  payload: T;
  meta?: Record<string, unknown>;
};
export type PublicAiTask<R = unknown> = Omit<AiTask<never, R>, 'owner' | 'payload' | 'meta'>;
export type AiTaskProcessor<T = unknown, R = unknown> = (task: AiTask<T, R>) => Promise<R>;

type Options<T, R> = {
  root: string;
  concurrency?: number;
  processors: Record<string, AiTaskProcessor<T, R>>;
};

const taskIdPattern = /^[0-9a-f-]{36}$/i;

export class AiTaskQueue<T = unknown, R = unknown> {
  private readonly root: string;
  private readonly concurrency: number;
  private readonly processors: Record<string, AiTaskProcessor<T, R>>;
  private readonly tasks = new Map<string, AiTask<T, R>>();
  private readonly pending: string[] = [];
  private running = 0;
  private ready: Promise<void>;

  constructor(options: Options<T, R>) {
    this.root = options.root;
    this.concurrency = Math.max(1, Math.min(8, Math.floor(options.concurrency || 1)));
    this.processors = options.processors;
    this.ready = this.restore();
  }

  async submit(input: { requestId: string; type: string; owner: string; payload: T; meta?: Record<string, unknown>; stage?: string; message?: string }) {
    await this.ready;
    if (!this.processors[input.type]) throw new Error(`未注册的异步任务类型：${input.type}`);
    const now = new Date().toISOString();
    const task: AiTask<T, R> = {
      id: randomUUID(), requestId: input.requestId, type: input.type, owner: input.owner,
      state: 'queued', stage: input.stage || 'queued', message: input.message || '任务已进入队列。',
      attempts: 0, createdAt: now, updatedAt: now, payload: input.payload, meta: input.meta,
    };
    this.tasks.set(task.id, task);
    this.pending.push(task.id);
    await this.persist(task);
    this.drain();
    return this.public(task);
  }

  async get(id: string, owner?: string) {
    await this.ready;
    if (!taskIdPattern.test(id)) return undefined;
    const task = this.tasks.get(id);
    if (!task || (owner && task.owner !== owner)) return undefined;
    return this.public(task);
  }

  async waitUntilReady() { await this.ready; }

  private async restore() {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    let names: string[] = [];
    try { names = (await readdir(this.root)).filter(name => name.endsWith('.json')); } catch { return; }
    for (const name of names) {
      try {
        const task = JSON.parse(await readFile(join(this.root, name), 'utf8')) as AiTask<T, R>;
        if (!taskIdPattern.test(task.id) || !task.type || !this.processors[task.type]) continue;
        if (task.state === 'running') {
          task.state = 'queued'; task.stage = 'queued'; task.message = '服务恢复后继续执行。'; task.updatedAt = new Date().toISOString();
        }
        this.tasks.set(task.id, task);
        if (task.state === 'queued') this.pending.push(task.id);
        if (task.state === 'queued') await this.persist(task);
      } catch (error) { console.warn('[ai-task-queue] skipped invalid task file', name, error instanceof Error ? error.message : error); }
    }
    this.drain();
  }

  private public(task: AiTask<T, R>): PublicAiTask<R> {
    const { owner: _owner, payload: _payload, meta: _meta, ...safe } = task;
    return safe;
  }

  private async persist(task: AiTask<T, R>) {
    const file = join(this.root, `${task.id}.json`);
    const temp = join(this.root, `${task.id}.${randomUUID()}.tmp`);
    await writeFile(temp, JSON.stringify(task), { encoding: 'utf8', mode: 0o600 });
    await rename(temp, file);
  }

  private drain() {
    while (this.running < this.concurrency && this.pending.length) {
      const id = this.pending.shift()!;
      const task = this.tasks.get(id);
      if (!task || task.state !== 'queued') continue;
      this.running++;
      void this.run(task).finally(() => { this.running--; this.drain(); });
    }
  }

  private async run(task: AiTask<T, R>) {
    const processor = this.processors[task.type];
    task.state = 'running'; task.stage = 'running'; task.message = '任务执行中。'; task.attempts += 1; task.updatedAt = new Date().toISOString();
    await this.persist(task);
    try {
      task.result = await processor(task);
      task.state = 'succeeded'; task.stage = 'completed'; task.message = '任务已完成。'; task.error = undefined;
    } catch (error) {
      task.state = 'failed'; task.stage = 'failed'; task.message = '任务失败。'; task.error = error instanceof Error ? error.message : '异步任务失败。';
    }
    task.updatedAt = new Date().toISOString();
    await this.persist(task);
  }
}

export async function removeAiTask(root: string, id: string) {
  if (!taskIdPattern.test(id)) return;
  await unlink(join(root, `${id}.json`)).catch(() => undefined);
}
