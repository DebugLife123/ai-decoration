// Isolated local smoke test. All AI/identity/wallet responses are explicit fixtures.
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { chromium } from '@playwright/test';
import { resolve } from 'node:path';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { createFloorplanWorkflowPlugin } from '../server/floorplanWorkflow/plugin.ts';
import { analysis, design, makeReview, makeReport } from '../server/floorplanWorkflow/fixtures.mjs';

const out = resolve('test-output/floorplan-workflow'); await mkdir(out, { recursive: true });
const image = await readFile('src/assets/generated/template-modern-living.png');
let renders = 0;
const settlements = [];
const json = (res, status, payload) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' }); res.end(JSON.stringify(payload)); };
const backend = http.createServer(async (req, res) => {
  try {
    if (req.method === 'OPTIONS') return json(res, 204, null);
    const chunks = []; for await (const part of req) chunks.push(part);
    const raw = Buffer.concat(chunks).toString();
    if (req.url === '/v1/images/edits') { renders++; assert.match(raw, /原始户型图/); assert.match(raw, /form-data; name="image"/); return json(res, 200, { data: [{ b64_json: image.toString('base64') }] }); }
    if (req.url === '/v1/chat/completions') {
      const body = JSON.parse(raw), task = body.messages[0].content, data = JSON.parse(body.messages[1].content[0].text);
      let result;
      if (task.includes('分析单层住宅')) result = analysis;
      else if (task.includes('制定全屋统一装修')) result = design;
      else if (task.includes('第一张为原始户型图')) result = makeReview(data.space.id === 'private' ? 'uncertain' : 'pass');
      else if (task.includes('生成中文装修汇报')) result = makeReport(data.accepted.map(r => r.spaceId));
      else throw new Error('Unexpected model prompt');
      return json(res, 200, { choices: [{ message: { content: JSON.stringify(result) } }] });
    }
    if (req.url === '/api/v1/auth/me') {
      const token = req.headers.authorization;
      if (!['Bearer test-alice', 'Bearer test-bob'].includes(token)) return json(res, 401, { message: 'Unauthorized' });
      return json(res, 200, { data: { id: token.endsWith('alice') ? 'alice' : 'bob', displayName: '测试用户', role: 'PERSONAL_USER' } });
    }
    if (req.url === '/internal/wallet/reserve') return json(res, 200, { data: { id: crypto.randomUUID() } });
    if (req.url === '/internal/wallet/settle') { settlements.push(JSON.parse(raw)); return json(res, 200, { data: {} }); }
    return json(res, 200, { code: 'SUCCESS', data: req.url.includes('profile') ? { displayName: '测试用户', avatarUrl: '' } : [], message: 'ok' });
  } catch (error) { console.error(error); json(res, 500, { error: String(error) }); }
});
await new Promise(resolve => backend.listen(0, '127.0.0.1', resolve));
const backendUrl = `http://127.0.0.1:${backend.address().port}`;
const vite = await createServer({ configFile: false, root: process.cwd(), server: { host: '127.0.0.1', port: 0, strictPort: false },
  define: { 'import.meta.env.VITE_BUSINESS_API_URL': JSON.stringify(backendUrl) }, resolve: { dedupe: ['react', 'react-dom'] },
  plugins: [react(), createFloorplanWorkflowPlugin({ AI_BASE_URL: backendUrl, CODEX2API_API_KEY: 'test-key', AI_VISION_MODEL: 'test-vision', AI_TEXT_MODEL: 'test-text', AI_IMAGE_MODEL: 'test-image', BACKEND_URL: backendUrl, CREDIT_GATEWAY_SECRET: 'test-wallet-secret-at-least-32-characters' })],
});
await vite.listen();
const origin = `http://127.0.0.1:${vite.httpServer.address().port}`;
let browser;
try {
  browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined) });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1080 }, deviceScaleFactor: 1 });
  await context.addInitScript(() => { sessionStorage.setItem('decoration-auth-session', JSON.stringify({ accessToken: 'test-alice', expiresInSeconds: 3600, issuedAt: Date.now(), user: { id: 'alice', email: 'test@example.invalid', displayName: '测试用户', accountType: 'personal', companyId: null, role: 'PERSONAL_USER' } })); });
  const page = await context.newPage(); const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin + '/floorplan-recognition');
  await page.getByRole('heading', { name: '先定下家的气质' }).waitFor();
  await page.screenshot({ path: resolve(out, 'desktop-upload.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: resolve(out, 'mobile-upload.png'), fullPage: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'mobile horizontal overflow');
  await page.setViewportSize({ width: 1440, height: 1080 });
  const floorplan = resolve(out, 'test-floorplan.png');
  const sourceData = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 1200; canvas.height = 1000;
    const ctx = canvas.getContext('2d'); ctx.fillStyle = 'white'; ctx.fillRect(0, 0, 1200, 1000);
    ctx.strokeStyle = '#252834'; ctx.lineWidth = 16; ctx.strokeRect(100, 100, 1000, 800);
    ctx.beginPath(); ctx.moveTo(520, 100); ctx.lineTo(520, 650); ctx.moveTo(520, 750); ctx.lineTo(520, 900); ctx.moveTo(520, 420); ctx.lineTo(1100, 420); ctx.stroke();
    ctx.strokeStyle = '#6A5AD4'; ctx.lineWidth = 10; ctx.beginPath(); ctx.moveTo(100, 260); ctx.lineTo(100, 480); ctx.moveTo(1100, 560); ctx.lineTo(1100, 790); ctx.stroke();
    ctx.fillStyle = '#f5f2fa'; ctx.fillRect(180, 200, 250, 350); ctx.fillStyle = '#d8d2c8'; ctx.fillRect(620, 600, 130, 200); ctx.fillRect(700, 200, 230, 100);
    return canvas.toDataURL('image/png');
  });
  await writeFile(floorplan, Buffer.from(sourceData.split(',')[1], 'base64'));
  await page.locator('input[type=file]').setInputFiles(floorplan);
  const start = page.getByRole('button', { name: '开始识别户型' }); await start.click();
  await page.getByText('我已对照原图核对空间关系，并了解标记的不确定内容').waitFor();
  await page.screenshot({ path: resolve(out, 'analysis-confirmation.png'), fullPage: true });
  assert.equal(renders, 0, 'no images before confirmation');
  await page.getByLabel('我已对照原图核对空间关系，并了解标记的不确定内容').check();
  await page.getByRole('button', { name: '确认并生成装修方案' }).click();
  await page.getByRole('button', { name: '确认并生成汇报' }).waitFor({ timeout: 60000 });
  assert.equal(renders, 2);
  assert.equal(await page.getByRole('button', { name: '下载 PPT' }).count(), 0);
  await page.getByLabel('我已对照原图确认，采用这张效果图').check();
  await page.screenshot({ path: resolve(out, 'review-confirmation.png'), fullPage: true });
  await page.getByRole('button', { name: '确认并生成汇报' }).click();
  await page.getByRole('button', { name: '下载 PPT' }).waitFor({ timeout: 30000 });
  await page.screenshot({ path: resolve(out, 'completed.png'), fullPage: true });
  const downloaded = [];
  for (const [label, filename] of [['下载 PPT', 'workflow.pptx'], ['下载 PDF', 'workflow.pdf']]) {
    const waiting = page.waitForEvent('download', { timeout: 60000 });
    await page.getByRole('button', { name: label }).click(); const download = await waiting;
    assert.equal(await download.failure(), null); await download.saveAs(resolve(out, filename)); downloaded.push(filename);
  }
  const webpDownload = page.waitForEvent('download', { timeout: 60000 });
  await page.evaluate(async () => {
    const { loadWorkflow } = await import('/src/features/floorplanWorkflow/client.ts');
    const { exportWorkflow } = await import('/src/features/floorplanWorkflow/report.ts');
    const saved = await loadWorkflow('alice');
    const image = new Image(); image.src = saved.job.results[0].image; await image.decode();
    const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height; canvas.getContext('2d').drawImage(image, 0, 0);
    saved.job.results[0].image = canvas.toDataURL('image/webp');
    await exportWorkflow(saved.job, saved.image, 'pptx');
  });
  await (await webpDownload).saveAs(resolve(out, 'workflow-webp.pptx'));
  const snapshot = await page.evaluate(async () => {
    const { loadWorkflow } = await import('/src/features/floorplanWorkflow/client.ts');
    const { buildReportPages, renderReportPage } = await import('/src/features/floorplanWorkflow/report.ts');
    const saved = await loadWorkflow('alice');
    const pages = buildReportPages(saved.job, saved.image);
    const rendered = [];
    for (const [i, p] of pages.entries()) rendered.push((await renderReportPage(p, i, pages.length)).toDataURL('image/png'));
    return { saved, rendered, titles: pages.map(p => p.title) };
  });
  for (const [index, data] of snapshot.rendered.entries()) await writeFile(resolve(out, `report-${index+1}.png`), Buffer.from(data.split(',')[1], 'base64'));
  await writeFile(resolve(out, 'job.json'), JSON.stringify(snapshot.saved.job, null, 2));
  await page.reload(); await page.getByRole('button', { name: '下载 PPT' }).waitFor(); assert.equal(renders, 2, 'reload must not generate again');
  assert.equal((await fetch(`${origin}/api/floorplan-workflow/jobs/${snapshot.saved.job.id}`)).status, 401);
  assert.equal((await fetch(`${origin}/api/floorplan-workflow/jobs/${snapshot.saved.job.id}`, { headers: { Authorization: 'Bearer test-bob' } })).status, 404);
  assert.equal((await fetch(`${origin}/api/floorplan-workflow/jobs`, { method: 'POST', headers: { Authorization: 'Bearer test-alice', 'Content-Type': 'application/json' }, body: JSON.stringify({ image: 'not-an-image', style: '现代简约', preferences: '' }) })).status, 400);
  assert.equal(settlements.reduce((total, hold) => total + hold.consumed, 0), 300);
  assert.deepEqual(errors, [], 'browser runtime errors');
  console.log(JSON.stringify({ status: 'passed', renders, totalCreditUnits: 300, reportPages: snapshot.titles, downloads: downloaded, browserErrors: errors }, null, 2));
} finally {
  await browser?.close(); await vite.close(); await new Promise(resolve => backend.close(resolve));
}




