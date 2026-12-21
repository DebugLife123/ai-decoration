import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { AiTaskQueue } from './aiTaskQueue.ts';

test('ai task queue acknowledges before the slow processor completes and persists result', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ai-task-'));
  try {
    const queue = new AiTaskQueue({
      root,
      processors: { render: async task => { await delay(90); return { imageUrl: `done:${task.payload.value}` }; } },
    });
    const started = Date.now();
    const created = await queue.submit({ requestId: 'request-1', type: 'render', owner: 'user-1', payload: { value: 'room' } });
    assert.ok(Date.now() - started < 80);
    assert.ok(['queued', 'running'].includes(created.state));
    assert.equal(created.result, undefined);
    let completed;
    for (let i = 0; i < 20; i += 1) {
      await delay(20);
      completed = await queue.get(created.id, 'user-1');
      if (completed?.state === 'succeeded') break;
    }
    assert.equal(completed?.state, 'succeeded');
    assert.deepEqual(completed?.result, { imageUrl: 'done:room' });
    assert.equal(await queue.get(created.id, 'other-user'), undefined);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('ai task queue requeues an interrupted task after restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ai-task-recovery-'));
  try {
    const first = new AiTaskQueue({ root, processors: { render: async () => 'first' } });
    await first.waitUntilReady();
    const created = await first.submit({ requestId: 'request-2', type: 'render', owner: 'user-2', payload: { value: 'x' } });
    for (let i = 0; i < 20; i += 1) { const done = await first.get(created.id, 'user-2'); if (done?.state === 'succeeded') break; await delay(10); }
    const second = new AiTaskQueue({ root, processors: { render: async () => 'recovered' } });
    await second.waitUntilReady();
    const done = await second.get(created.id, 'user-2');
    assert.equal(done?.state, 'succeeded');
  } finally { await rm(root, { recursive: true, force: true }); }
});
