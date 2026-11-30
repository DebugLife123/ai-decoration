import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { WorkflowEngine } from './engine.ts';
import { AnalysisSchema, DesignSchema, validateDesign } from '../../src/features/floorplanWorkflow/schema.ts';
import { imageMime } from './models.ts';
import { analysis, design, makeReview, makeReport, tinyImage } from './fixtures.mjs';

const copy = value => structuredClone(value);
function setup(overrides = {}) {
  const calls = { renders: 0, reviews: 0, reports: 0, credits: 0 };
  const models = {
    analyze: async () => copy(analysis), plan: async () => copy(design),
    render: async () => { calls.renders++; return tinyImage; },
    review: async () => { calls.reviews++; return makeReview(); },
    report: async (_analysis, _design, accepted) => { calls.reports++; return makeReport(accepted.map(r => r.spaceId)); }, ...overrides,
  };
  const engine = new WorkflowEngine(models);
  const charge = async (units, _label, operation) => { const result = await operation(); calls.credits += units; return result; };
  const job = engine.start('alice', tinyImage, '现代简约', '', charge);
  return { engine, job, calls };
}
async function until(engine, id, stage) {
  for (let i = 0; i < 200; i++) { const job = engine.get(id, 'alice'); if (job.stage === stage) { await delay(0); return job; } await delay(2); }
  assert.fail(`Expected ${stage}, got ${engine.get(id, 'alice').stage}`);
}
async function generate(context) {
  await until(context.engine, context.job.id, 'awaiting_analysis');
  context.engine.continue(context.job.id, 'alice', {}, '');
}

test('happy path: explicit analysis confirmation, shared design, full report', async () => {
  const c = setup();
  await until(c.engine, c.job.id, 'awaiting_analysis'); assert.equal(c.calls.renders, 0);
  await generate(c); const result = await until(c.engine, c.job.id, 'complete');
  assert.equal(result.results.length, 2); assert.deepEqual(result.acceptedIds, ['public', 'private']); assert.equal(c.calls.credits, 3); assert.equal(c.calls.reports, 1);
});
test('cross-user jobs are inaccessible and copies cannot mutate stored data', async () => {
  const c = setup(); assert.throws(() => c.engine.get(c.job.id, 'bob'), /不存在/);
  const job = await until(c.engine, c.job.id, 'awaiting_analysis'); job.analysis.rooms[0].name = 'tampered';
  assert.equal(c.engine.get(c.job.id, 'alice').analysis.rooms[0].name, '客厅');
});
test('unsupported input never reaches planning', async () => {
  const c = setup({ analyze: async () => ({ ...copy(analysis), supported: false }) });
  await until(c.engine, c.job.id, 'awaiting_analysis'); assert.throws(() => c.engine.continue(c.job.id, 'alice', {}, ''), /尚不能/); assert.equal(c.calls.renders, 0);
});
test('obvious failures trigger exactly one regeneration per space and cannot enter report', async () => {
  const c = setup({ review: async () => makeReview('fail') }); await generate(c);
  const result = await until(c.engine, c.job.id, 'awaiting_review');
  assert.equal(c.calls.renders, 4); assert.ok(result.results.every(r => r.attempts === 2 && r.status === 'fail'));
  assert.throws(() => c.engine.confirm(c.job.id, 'alice', ['public']), /明确错误/); assert.equal(c.calls.reports, 0);
});
test('uncertain findings are not automatically accepted or regenerated', async () => {
  const c = setup({ review: async () => makeReview('uncertain') }); await generate(c);
  await until(c.engine, c.job.id, 'awaiting_review'); assert.equal(c.calls.renders, 2); assert.equal(c.calls.reports, 0);
  c.engine.confirm(c.job.id, 'alice', ['public']); const result = await until(c.engine, c.job.id, 'complete');
  assert.deepEqual(result.omittedNames, ['主卧']); assert.equal(result.results[0].confirmed, true); assert.deepEqual(result.report.spaces.map(s => s.spaceId), ['public']);
});
test('review outage requires human confirmation, image transport failures never auto-retry', async () => {
  const c = setup({ review: async () => { throw new Error('timeout'); } }); await generate(c);
  const reviewed = await until(c.engine, c.job.id, 'awaiting_review'); assert.ok(reviewed.results.every(r => r.status === 'uncertain'));
  let attempts = 0; const d = setup({ render: async () => { attempts++; throw new Error('network timeout'); } }); await generate(d);
  const failed = await until(d.engine, d.job.id, 'awaiting_review'); assert.equal(attempts, 2); assert.ok(failed.results.every(r => r.status === 'error')); assert.equal(d.calls.credits, 1);
});
test('report failure retries text only, never regenerates accepted images', async () => {
  let attempt = 0; const c = setup({ report: async () => { if (++attempt === 1) throw new Error('report down'); return makeReport(); } });
  await generate(c); const failed = await until(c.engine, c.job.id, 'failed'); assert.equal(failed.failedStage, 'report');
  c.engine.retry(c.job.id, 'alice'); await until(c.engine, c.job.id, 'complete'); assert.equal(c.calls.renders, 2); assert.equal(c.calls.credits, 3);
});
test('duplicate actions are rejected while plan is executing', async () => {
  const c = setup({ plan: async () => { await delay(20); return copy(design); } }); await generate(c);
  assert.throws(() => c.engine.continue(c.job.id, 'alice', {}, ''), /尚不能/); await until(c.engine, c.job.id, 'complete'); assert.equal(c.calls.renders, 2);
});
test('coverage and topology validation reject duplicate, missing and disconnected rooms', () => {
  assert.doesNotThrow(() => validateDesign(AnalysisSchema.parse(analysis), DesignSchema.parse(design)));
  const wrong = copy(design); wrong.spaces = [{ ...wrong.spaces[0], roomIds: ['living', 'dining', 'bedroom'] }]; assert.throws(() => validateDesign(analysis, wrong), /未确认开放连通/);
  const missing = copy(design); missing.spaces.pop(); assert.throws(() => validateDesign(analysis, missing), /未完整/);
  const duplicate = copy(analysis); duplicate.rooms[1].id = 'living'; assert.equal(AnalysisSchema.safeParse(duplicate).success, false);
});
test('malformed model output is rejected before rendering', async () => {
  const c = setup({ plan: async () => ({ ...copy(design), palette: [{ name: 'unsafe', color: 'url(fake)' }] }) }); await generate(c);
  const result = await until(c.engine, c.job.id, 'failed'); assert.equal(result.failedStage, 'planning'); assert.equal(c.calls.renders, 0);
});
test('report cannot invent extra delivered spaces', async () => {
  const c = setup({ report: async () => makeReport(['public', 'private', 'invented']) }); await generate(c);
  const result = await until(c.engine, c.job.id, 'failed'); assert.equal(result.failedStage, 'report'); assert.match(result.error, /不一致/);
});
test('image signature check rejects fake image MIME types', () => {
  assert.equal(imageMime(tinyImage), 'image/png'); assert.throws(() => imageMime('data:image/png;base64,' + Buffer.from('this is not a png image').toString('base64')), /不符/); assert.throws(() => imageMime('https://example.com/image.png'), /格式无效/);
});
