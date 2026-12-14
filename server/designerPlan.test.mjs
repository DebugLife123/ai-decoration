import assert from 'node:assert/strict';
import test from 'node:test';
import { sheetFrom, verdict } from './designerPlan.ts';
test('recognition requires positioned evidence, not a room guess', () => {
  const room = { label: '主卫', fact: '坐便紧邻主卫外窗', x: 0.4, y: 0.6 };
  assert.equal(sheetFrom(JSON.stringify({ rooms: [room], questions: [] })).rooms[0].id, 'R1');
  assert.throws(() => sheetFrom(JSON.stringify({ rooms: [{ ...room, x: 2 }], questions: [] })));
  assert.throws(() => sheetFrom('{"rooms":[],"questions":[]}'));
});
test('known deviations can be repaired, unknown observations cannot authorize edits', () => {
  const val = (s) => ({ status: s, location: '主卫', observed: '记录实际设备及开口' });
  const obj = {
    structure: val('pass'),
    openings: val('unknown'),
    furniture: val('fail'),
    style: val('pass'),
  };
  const review = verdict(JSON.stringify(obj));
  assert.equal(review.status, 'fail');
  assert.ok(review.fix);
  obj.furniture = val('pass');
  assert.equal(verdict(JSON.stringify(obj)).status, 'unknown');
  assert.equal(verdict(JSON.stringify(obj)).fix, '');
  delete obj.style;
  assert.throws(() => verdict(JSON.stringify(obj)));
});
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { designerPlanApi } from './designerPlan.ts';

const check = { status: 'pass', location: '客厅入口', observed: '符合原图' };
const review = { structure: check, openings: check, furniture: check, style: check };
const aperture = (expected, actual) => ({
  location: '客厅入口',
  expected,
  actual,
  observed: '门叶伸入过道',
});

test('bird review distinguishes closed leaves, fixed glass, leafless passages and uncertainty', () => {
  for (const state of ['closed', 'open', 'fixed', 'leafless']) {
    assert.equal(
      verdict(JSON.stringify({ ...review, apertures: [aperture(state, state)] }), true).status,
      'pass',
    );
  }
  const unknown = verdict(
    JSON.stringify({ ...review, apertures: [aperture('closed', 'unknown')] }),
    true,
  );
  assert.equal(unknown.status, 'unknown');
  assert.equal(unknown.fix, '');
  assert.throws(() => verdict(JSON.stringify(review), true));
});

async function listen(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

test('two failed repairs hand off to the designer, and rooms use the confirmed replacement', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'designer-plan-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const wallet = await listen(t, (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        data:
          req.url === '/api/v1/auth/me'
            ? { id: 'designer', displayName: '设计师', role: 'PERSONAL_USER' }
            : { id: 'test-hold' },
      }),
    );
  });
  const renders = [];
  let reviews = 0;
  const vision = async (_prompt, images) => {
    if (images.length === 1)
      return JSON.stringify({
        rooms: [{ label: '客厅', fact: '客厅入口', x: 0.5, y: 0.5 }],
        questions: [],
      });
    reviews++;
    return JSON.stringify(
      images.length === 2 ? { ...review, apertures: [aperture('closed', 'open')] } : review,
    );
  };
  const source = 'data:image/png;base64,c291cmNl';
  const replacement =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aV9sAAAAASUVORK5CYII=';
  const render = async (prompt, images) => {
    renders.push({ prompt, images });
    return `data:image/png;base64,${Buffer.from('version' + renders.length).toString('base64')}`;
  };
  const base = await listen(
    t,
    designerPlanApi(
      { BACKEND_URL: wallet, CREDIT_GATEWAY_SECRET: 'x'.repeat(32), DESIGNER_PLAN_DIR: root },
      vision,
      render,
    ),
  );
  const post = (path, data) =>
    fetch(base + path, {
      method: 'POST',
      headers: { authorization: 'Bearer test' },
      body: JSON.stringify(data),
    });
  const created = await post('/', { source, style: '现代', styleNote: '木色' });
  assert.equal(created.status, 202);
  const { id } = await created.json();
  async function waitFor(phase) {
    for (let i = 0; i < 150; i++) {
      const state = await (
        await fetch(`${base}/${id}`, { headers: { authorization: 'Bearer test' } })
      ).json();
      if (state.phase === phase) return state;
      assert.notEqual(state.phase, 'blocked', state.message);
      await delay(20);
    }
    assert.fail(`Did not reach ${phase}`);
  }
  const { revision } = await waitFor('confirm');
  assert.equal((await post(`/${id}/confirm`, { revision, answers: {} })).status, 202);
  const manual = await waitFor('manual');
  assert.deepEqual(
    manual.candidates.map((c) => [c.attempt, c.status]),
    [
      [1, 'fail'],
      [2, 'fail'],
      [3, 'fail'],
    ],
  );
  assert.equal(renders.length, 3);
  for (const r of renders) assert.match(r.prompt, /可开启窗扇关闭/);
  assert.match(renders[2].prompt, /应为 closed，实见 open/);
  const image = manual.candidates.at(-1).image;
  assert.equal(
    (await post(`/${id}/manual`, { revision, image: manual.candidates[0].image, replacement }))
      .status,
    409,
  );
  assert.equal((await post(`/${id}/manual`, { revision, image, replacement: source })).status, 400);
  assert.equal((await post(`/${id}/manual`, { revision, image, replacement })).status, 202);
  const done = await waitFor('done');
  assert.equal(done.approved, done.manualReview.image);
  assert.equal(done.manualReview.base, image);
  assert.equal(reviews, 4);
  assert.deepEqual(renders[3].images, [source, replacement]);
  assert.equal((await post(`/${id}/manual`, { revision, image, replacement })).status, 409);
});
