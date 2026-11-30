import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createModels } from './models.ts';
import { analysis, design, makeReview, makeReport, tinyImage } from './fixtures.mjs';

async function withUpstream(run, responder) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    calls.push({ path: req.url, authorization: req.headers.authorization, body });
    const reply = responder?.(req, body) || { status: 200, data: { choices: [{ message: { content: JSON.stringify(analysis) } }] } };
    res.writeHead(reply.status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(reply.data));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const config = { baseUrl: `http://127.0.0.1:${server.address().port}`, apiKey: 'test-vision-key', imageApiKey: 'test-image-key', visionModel: 'test-vision', textModel: 'test-text', imageModel: 'test-image', textTimeout: 10000, imageTimeout: 10000 };
  try { await run(config, calls); } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}
test('standard prefix remains /v1 and an existing /v1 suffix is not doubled', async () => {
  await withUpstream(async (config, calls) => {
    await createModels(config).analyze(tinyImage);
    await createModels({ ...config, baseUrl: config.baseUrl + '/v1/' }).analyze(tinyImage);
    assert.deepEqual(calls.map(c => c.path), ['/v1/chat/completions', '/v1/chat/completions']);
  });
});
test('explicit empty prefix supports root-mounted APIs and separates image credentials', async () => {
  await withUpstream(async (config, calls) => {
    const models = createModels({ ...config, apiPrefix: '' });
    await models.analyze(tinyImage);
    const result = await models.render(tinyImage, analysis, design, design.spaces[0]);
    assert.equal(result, tinyImage);
    assert.equal(calls[0].path, '/chat/completions'); assert.equal(calls[0].authorization, 'Bearer test-vision-key');
    assert.equal(calls[1].path, '/images/edits'); assert.equal(calls[1].authorization, 'Bearer test-image-key');
    assert.match(calls[1].body, /name="image"/); assert.match(calls[1].body, /name="response_format"\r\n\r\nb64_json/);
  }, req => req.url.includes('/images/') ? { status: 200, data: { data: [{ b64_json: tinyImage.split(',')[1] }] } } : undefined);
});
test('auth and route errors are actionable and never echo an upstream key', async () => {
  for (const [status, pattern] of [[401, /密钥无效/], [404, /接口路径或模型不存在/], [403, /没有访问/]]) {
    await withUpstream(async config => {
      await assert.rejects(createModels(config).analyze(tinyImage), error => { assert.match(error.message, pattern); assert.equal(error.message.includes('secret-upstream-key'), false); return true; });
    }, () => ({ status, data: { error: 'secret-upstream-key' } }));
  }
});
test('visual review sends both images while report remains compatible with text-only models', async () => {
  await withUpstream(async (config, calls) => {
    const models = createModels(config);
    await models.review(tinyImage, tinyImage, analysis, design, design.spaces[0]);
    await models.report(analysis, design, [{ spaceId: 'public', image: tinyImage, status: 'pass', review: makeReview(), attempts: 1 }], ['主卧']);
    const review = JSON.parse(calls[0].body), report = JSON.parse(calls[1].body);
    assert.equal(review.model, 'test-vision'); assert.equal(review.messages[1].content.filter(c => c.type === 'image_url').length, 2);
    assert.equal(report.model, 'test-text'); assert.equal(report.messages[1].content.filter(c => c.type === 'image_url').length, 0);
    assert.match(report.messages[1].content[0].text, /visibleDescription/);
  }, (_req, body) => ({ status: 200, data: { choices: [{ message: { content: JSON.stringify(JSON.parse(body).messages[0].content.includes('生成中文装修汇报') ? makeReport(['public']) : makeReview()) } }] } }));
});
