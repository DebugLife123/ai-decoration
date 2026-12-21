import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { createAiGatewayPlugin } from './aiGateway.ts';

function requestJson(url, options = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { ...options, headers: { Authorization: 'Bearer test-user', ...options.headers } }, res => {
      const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()) }));
    });
    req.on('error', reject); if (options.body) req.write(options.body); req.end();
  });
}

test('room edit task endpoint returns 202 and completes through the local queue', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ai-task-gateway-'));
  const originalFetch = globalThis.fetch;
  const routes = [];
  let imageCalls = 0;
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    if (path.endsWith('/auth/me')) return Response.json({ data: { id: 'test-user', displayName: '测试用户', role: 'PERSONAL_USER' } });
    if (path.includes('/internal/wallet/reserve')) return Response.json({ data: { id: 'hold-1' } });
    if (path.includes('/internal/wallet/settle')) return Response.json({ data: {} });
    if (path.endsWith('/images/edits')) { imageCalls += 1; await delay(120); return Response.json({ data: [{ b64_json: 'iVBORw0KGgo=' }] }); }
    throw new Error(`unexpected fetch: ${path}`);
  };
  const plugin = createAiGatewayPlugin({ AI_TASK_DIR: root, CREDIT_GATEWAY_SECRET: 'test-secret-at-least-32-characters', BACKEND_URL: 'http://mock-wallet.invalid', CODEX2API_API_KEY: 'mock-key', AI_BASE_URL: 'http://mock.invalid', AI_IMAGE_MODEL: 'mock-image', AI_VISION_MODEL: 'mock-vision' });
  plugin.configureServer({ middlewares: { use(path, handler) { routes.push([path, handler]); } } });
  const server = createServer((req, res) => {
    const route = routes.find(([path]) => req.url === path || req.url.startsWith(`${path}/`));
    if (!route) return res.writeHead(404).end();
    req.url = req.url.slice(route[0].length) || '/';
    return route[1](req, res, () => res.writeHead(404).end());
  });
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const startedAt = Date.now();
    const started = await requestJson(`${base}/api/ai/edit-room-image-jobs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image: 'data:image/png;base64,aGVsbG8=', mask: 'data:image/png;base64,aGVsbG8=', instruction: '修改墙面', roomName: '客厅', style: '现代简约' }) });
    assert.equal(started.status, 202);
    assert.ok(Date.now() - startedAt < 100);
    let status;
    for (let i = 0; i < 20; i += 1) { await delay(30); status = await requestJson(`${base}/api/ai/edit-room-image-jobs/${started.body.taskId}`); if (status.body.state === 'succeeded') break; }
    assert.equal(status.body.state, 'succeeded');
    assert.match(status.body.result.imageUrl, /^data:image\/png;base64,/);
    assert.equal(imageCalls, 1);
  } finally {
    await new Promise(resolve => server.close(resolve));
    globalThis.fetch = originalFetch;
    await rm(root, { recursive: true, force: true });
  }
});
