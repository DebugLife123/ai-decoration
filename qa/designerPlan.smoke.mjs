// Start the local app and demo login first. No model calls or project writes: mock these two routes.
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import sharp from 'sharp';
const root = process.env.APP_BASE_URL || 'http://127.0.0.1:5173';
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge' });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 } }),
    errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const png = async (color) =>
    sharp({ create: { width: 200, height: 200, channels: 3, background: color } })
      .png()
      .toBuffer();
  const white = await png('white'),
    red = await png('red');
  await page.goto(root + '/login/demo?next=%2Fdesigner-plan');
  await page.getByRole('heading', { name: '户型设计图板' }).waitFor();
  await page.getByRole('button', { name: /选择风格 ·/ }).click();
  const dlg = page.getByRole('dialog', { name: '选择空间风格' });
  await dlg.getByRole('button').nth(2).click();
  await page
    .getByLabel('选择户型图', { exact: true })
    .setInputFiles({ name: 'plan.png', mimeType: 'image/png', buffer: white });
  await page.getByAltText('本地方案图预览').waitFor();
  assert.ok(await page.getByRole('button', { name: '开始识读图纸' }).isEnabled());
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await page.setViewportSize({ width: 1280, height: 850 });
  const id = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    endpoint = `/api/designer-plans/${id}`;
  let accepted,
    mask,
    uploaded = white;
  const p = {
    id,
    revision: 'r',
    source: 'source',
    style: '现代',
    phase: 'done',
    message: '完成',
    answers: {},
    candidates: [
      { subject: '全屋鸟瞰', image: 'bird', attempt: 2, status: 'pass', note: '通过' },
      { subject: '客厅', image: 'room', attempt: 1, status: 'pass', note: '通过' },
    ],
  };
  await page.route(`**${endpoint}**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.includes('/image/'))
      return route.fulfill({ contentType: 'image/png', body: uploaded });
    if (path.endsWith('/adopt-edit')) {
      accepted = route.request().postDataJSON();
      uploaded = Buffer.from(accepted.replacement.split(',')[1], 'base64');
      p.candidates[1].image = 'adopted';
      return route.fulfill({ json: { id } });
    }
    return route.fulfill({ json: p });
  });
  await page.route('**/api/ai/edit-room-image', (r) => {
    mask = r.request().postDataJSON().mask;
    return r.fulfill({
      json: { imageUrl: 'data:image/png;base64,' + red.toString('base64'), model: 'fixture' },
    });
  });
  await page.goto(root + `/designer-plan?project=${id}`);
  const select = page.getByLabel('选择查看空间');
  await select.waitFor();
  assert.deepEqual(await select.locator('option').allTextContents(), ['全屋鸟瞰', '客厅']);
  await page.getByRole('button', { name: '局部修改' }).click();
  await page.getByRole('button', { name: '圈选', exact: true }).click();
  const canvas = page.getByLabel('涂抹需要修改的区域');
  await page.waitForFunction(
    () => document.querySelector('.room-editor-image-stack canvas')?.width === 200,
  );
  const rect = await canvas.boundingBox();
  for (const [i, [x, y]] of [
    [0.25, 0.25],
    [0.75, 0.25],
    [0.75, 0.75],
    [0.25, 0.75],
    [0.25, 0.25],
  ].entries()) {
    await page.mouse.move(rect.x + rect.width * x, rect.y + rect.height * y);
    if (i === 0) await page.mouse.down();
  }
  await page.mouse.up();
  await page.getByLabel('修改要求').fill('只将圈中的部分改成红色');
  await page.getByRole('button', { name: '生成编辑候选' }).click();
  await page.getByRole('button', { name: '采用此版本' }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.equal(accepted.image, 'room');
  assert.ok(mask.startsWith('data:image/png;'));
  const raw = await sharp(uploaded).removeAlpha().raw().toBuffer();
  assert.deepEqual([...raw.subarray(0, 3)], [255, 255, 255]);
  const i = (100 * 200 + 100) * 3;
  assert.deepEqual([...raw.subarray(i, i + 3)], [255, 0, 0]);
  assert.deepEqual(errors, []);
  console.log(
    'PASS: upload/preview, style picker, mobile width, finals, lasso, unchanged outside pixels and adoption',
  );
} finally {
  await browser.close();
}
