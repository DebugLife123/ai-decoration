import { parseEnv } from 'node:util';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { createModels } from '../server/floorplanWorkflow/models.ts';
import { aiDispatcher } from '../server/aiTransport.ts';
import { validateDesign, reviewStatus } from '../src/features/floorplanWorkflow/schema.ts';

// Explicit opt-in: this script makes paid upstream calls; it does not exercise login/wallet.
if (!process.argv.includes('--run')) throw new Error('真实付费测试须显式传入 --run，并提供户型图片路径。');
const input = process.argv.find((arg, index) => index > 1 && arg !== '--run');
if (!input) throw new Error('用法：node --experimental-strip-types qa/floorplanWorkflow.live.mjs <image.png> --run');
// Parse only this workspace file: inherited credentials must not silently replace the supplied keys.
const env = parseEnv(await readFile('.env', 'utf8'));
const output = resolve('test-output/floorplan-live/full-workflow');
await mkdir(output, { recursive: true });
const save = (name, value) => writeFile(resolve(output, name + '.json'), JSON.stringify(value, null, 2));
const mime = ({ '.jpg': 'jpeg', '.jpeg': 'jpeg', '.png': 'png', '.webp': 'webp' })[extname(input).toLowerCase()];
if (!mime) throw new Error('仅支持 PNG/JPEG/WebP 图片。');
const image = `data:image/${mime};base64,${(await readFile(input)).toString('base64')}`;
const models = createModels({ baseUrl: env.AI_BASE_URL, apiPrefix: env.AI_WORKFLOW_API_PREFIX,
  apiKey: env.CODEX2API_API_KEY, imageApiKey: env.AI_IMAGE_API_KEY, visionModel: env.AI_VISION_MODEL,
  textModel: env.AI_TEXT_MODEL, imageModel: env.AI_IMAGE_MODEL,
  textTimeout: Number(env.AI_ANALYSIS_TIMEOUT_MS) || 180000, imageTimeout: Number(env.AI_IMAGE_TIMEOUT_MS) || 300000 });
const timings = [];
async function timed(stage, operation) {
  const start = Date.now(); console.log(JSON.stringify({ stage, event: 'start' }));
  try { const value = await operation(); const event = { stage, ok: true, ms: Date.now() - start }; timings.push(event); console.log(JSON.stringify(event)); return value; }
  catch (error) { const event = { stage, ok: false, ms: Date.now() - start, error: error.message }; timings.push(event); console.log(JSON.stringify(event)); throw error; }
  finally { await save('timings', timings); }
}
try {
  const analysis = await timed('analysis', () => models.analyze(image)); await save('analysis', analysis);
  if (!analysis.supported) throw new Error('模型认为输入图纸不适合生成。');
  const design = validateDesign(analysis, await timed('planning', () => models.plan(analysis, '温暖原木', '严格保留原图墙体和门窗，不新增开口。开放客餐厅合成一张效果图，独立卧室单独生成。')));
  await save('design', design);
  const results = [];
  // Same one-correction policy as the product; transport failures are never automatically retried.
  for (const space of design.spaces) {
    const result = { spaceId: space.id, attempts: 0, status: 'error' };
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        result.attempts++;
        const correction = result.review ? [result.review.correction, ...['structure', 'openings', 'relations', 'style'].filter(key => result.review[key].status === 'fail').map(key => result.review[key].reason)].join('；') : undefined;
        result.image = await timed(`render:${space.id}:${attempt + 1}`, () => models.render(image, analysis, design, space, correction));
        const extension = result.image.startsWith('data:image/jpeg') ? 'jpg' : result.image.startsWith('data:image/webp') ? 'webp' : 'png';
        await writeFile(resolve(output, `${space.id}-${attempt + 1}.${extension}`), Buffer.from(result.image.split(',')[1], 'base64'));
        result.review = await timed(`review:${space.id}:${attempt + 1}`, () => models.review(image, result.image, analysis, design, space));
        await save(`review-${space.id}-${attempt + 1}`, result.review);
        result.status = reviewStatus(result.review);
        if (result.status !== 'fail') break;
      }
    } catch (error) { result.status = 'error'; result.error = error.message; }
    results.push(result);
    await save('results-summary', results.map(result => ({ spaceId: result.spaceId, attempts: result.attempts, status: result.status, review: result.review, error: result.error })));
  }
  const accepted = results.filter(result => result.status === 'pass');
  const omitted = design.spaces.filter(space => !accepted.some(result => result.spaceId === space.id)).map(space => space.name);
  let report;
  if (accepted.length) {
    report = await timed('report', () => models.report(analysis, design, accepted, omitted));
    const ids = report.spaces.map(space => space.spaceId);
    if (new Set(ids).size !== accepted.length || ids.length !== accepted.length || accepted.some(result => !ids.includes(result.spaceId))) throw new Error('报告空间与复核通过空间不匹配。');
    await save('report', report);
  }
  const now = Date.now();
  await save('job', { id: 'live-model-adapter-test', revision: 1, createdAt: now, expiresAt: now + 3600000,
    stage: report ? 'complete' : 'awaiting_review', message: '真实模型适配器测试；未测试业务登录与钱包。', style: '温暖原木', preferences: '',
    analysis, design, results, report, acceptedIds: accepted.map(result => result.spaceId), omittedNames: omitted });
  console.log(JSON.stringify({ done: true, output, reportGenerated: !!report, accepted: accepted.length, total: results.length, omitted }));
} finally { await aiDispatcher.close(); }

