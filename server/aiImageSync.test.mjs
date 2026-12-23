import assert from 'node:assert/strict';
import { test } from 'node:test';
import { callImageUpstream, generate, generatePublicSpaceAnalysis } from './aiGateway.ts';

const config = { baseUrl: 'https://www.codex2api.com', apiKey: 'test-key', imageModel: 'test-image' };
const png = 'iVBORw0KGgo=';
const dataUrl = `data:image/png;base64,${png}`;

test('new jobs request inline bytes on sync JSON and multipart endpoints even with legacy auto config', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const body = init.body;
    calls.push([new URL(url).pathname, body instanceof FormData ? body.get('response_format') : JSON.parse(body).response_format]);
    return Response.json({ data: [{ b64_json: png, url: 'https://cdn.invalid/unused' }] });
  });
  assert.equal((await generate(config, 'draw')).imageUrl, dataUrl);
  assert.equal((await generatePublicSpaceAnalysis({ ...config, imageMode: 'auto' }, dataUrl, '客厅', 'modern')).imageUrl, dataUrl);
  assert.deepEqual(calls, [['/v1/images/generations', 'b64_json'], ['/v1/images/edits', 'b64_json']]);
});

test('URL-only, corrupt or ambiguous sync responses never cause a download or resubmit', async t => {
  for (const payload of [{ data: [{ url: 'https://cdn.invalid/image' }] }, { data: [{ b64_json: 'bm90IGFuIGltYWdl' }] }, null]) {
    const mock = t.mock.method(globalThis, 'fetch', async () => {
      if (!payload) throw new TypeError('socket reset');
      return Response.json(payload);
    });
    await assert.rejects(generate(config, 'draw'), error => error.accepted === true);
    assert.equal(mock.mock.callCount(), 1);
    mock.mock.restore();
  }
});

test('a checkpoint from before rollout still polls the existing upstream task instead of submitting', async t => {
  const urls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    urls.push(new URL(url).pathname);
    return Response.json({ status: 'completed', data: [{ b64_json: png }] });
  });
  assert.equal((await callImageUpstream(config, '/images/edits', { method: 'POST' }, { resumeId: 'old-job' })).imageUrl, dataUrl);
  assert.deepEqual(urls, ['/v1/images/tasks/old-job']);
});
