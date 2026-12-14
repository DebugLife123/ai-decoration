import sharp from 'sharp';
import { cropReference, parseShot } from './designerRoomShot.ts';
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

for (const mode of ['manual', 'retry', 'incomplete', 'recompose'])
  test(
    mode === 'recompose'
      ? 'wrong room camera regenerates from crops only and rejects a repeated overhead'
      : mode === 'incomplete'
        ? 'incomplete first bird review allows continuing without a replacement or a rerender'
        : mode === 'retry'
          ? 'timeout retries resume the interrupted step and a designer can use the final bird unchanged'
          : 'two failed repairs allow a manual replacement',
    async (t) => {
      const direct = mode === 'retry';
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
      const shot = {
        cadBox: [0.1, 0.2, 0.8, 0.7],
        birdBox: [0.05, 0.1, 0.75, 0.8],
        station: '客厅垭口',
        toward: '茶台',
        visible: '左侧茶凳',
      };
      const png = async (color) =>
        'data:image/png;base64,' +
        (
          await sharp({ create: { width: 80, height: 64, channels: 3, background: color } })
            .png()
            .toBuffer()
        ).toString('base64');
      const versions = [];
      let reviews = 0;
      const interrupted = new Set();
      function timeoutOnce(step) {
        if (direct && !interrupted.has(step)) {
          interrupted.add(step);
          throw Object.assign(new Error('deadline'), { status: 504 });
        }
      }
      const vision = async (_prompt, images) => {
        if (_prompt.includes('取景工单')) return JSON.stringify(shot);
        if (images.length === 1) {
          timeoutOnce('read');
          return JSON.stringify({
            rooms: (direct ? ['客厅', '主卧'] : ['客厅']).map((label) => ({
              label,
              fact: '入口',
              x: 0.5,
              y: 0.5,
            })),
            questions: [],
          });
        }
        if (images.length === 2 && renders.length === 3) timeoutOnce('bird-review');
        if (images.length === 3 && renders.length === 5) timeoutOnce('room-review');
        reviews++;
        if (mode === 'incomplete' && images.length === 2) return '{}';
        return JSON.stringify(
          images.length === 2
            ? { ...review, apertures: [aperture('closed', 'open')] }
            : {
                ...review,
                frame: {
                  kind: mode === 'recompose' ? 'overhead' : 'eye_level',
                  observed: '所见机位与范围',
                },
              },
        );
      };
      const source = await png('white'),
        replacement = await png('red');
      const render = async (prompt, images) => {
        if (renders.length === 1) timeoutOnce('render-repair');
        renders.push({ prompt, images });
        versions.push(await png({ r: 20 * renders.length, g: 50, b: 60 }));
        return versions.at(-1);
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
      async function retry(phase, expectedImages) {
        const state = await waitFor('blocked');
        assert.equal(state.retryPhase, phase);
        assert.equal(state.candidates.length, expectedImages);
        assert.equal((await post(`/${id}/retry`, { revision: state.revision })).status, 202);
      }
      if (direct) await retry('reading', 0);
      const { revision } = await waitFor('confirm');
      assert.equal((await post(`/${id}/retry`, { revision })).status, 409);
      assert.equal((await post(`/${id}/confirm`, { revision, answers: {} })).status, 202);
      if (direct) {
        await retry('bird', 1);
        await retry('bird', 3);
      }
      const manual = await waitFor('decision');
      if (mode === 'incomplete') {
        assert.equal(manual.candidates.length, 1);
        const [bird] = manual.candidates;
        assert.equal(bird.status, 'unknown');
        assert.equal((await post(`/${id}/approve`, { revision, image: bird.image })).status, 202);
        const done = await waitFor('done');
        assert.equal(done.approved, bird.image);
        assert.equal(renders.length, 2);
        assert.equal(done.manualReview, undefined);
        return;
      }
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
      assert.equal(
        (
          await post(`/${id}/manual`, {
            revision,
            image,
            replacement: 'data:image/png;base64,c291cmNl',
          })
        ).status,
        400,
      );
      if (direct) {
        assert.equal(
          (await post(`/${id}/approve`, { revision, image: manual.candidates[0].image })).status,
          409,
        );
        assert.equal((await post(`/${id}/approve`, { revision, image })).status, 202);
        await retry('rooms', 5);
        const done = await waitFor('done');
        assert.equal(done.approved, image);
        assert.equal(renders.length, 5);
        assert.equal(reviews, 5);
        assert.equal(done.candidates.length, 5);
        assert.deepEqual(renders[4].images, [
          await cropReference(source, shot.cadBox),
          await cropReference(versions[2], shot.birdBox),
        ]);
        return;
      }
      assert.equal((await post(`/${id}/manual`, { revision, image, replacement })).status, 202);
      if (mode === 'recompose') {
        const stopped = await waitFor('blocked');
        assert.equal(stopped.candidates.at(-1).status, 'fail');
        assert.equal(renders.length, 5);
        assert.match(renders[4].prompt, /全新构图/);
        assert.deepEqual(renders[4].images, renders[3].images);
        assert.ok(!renders[4].images.includes(versions[3]));
        return;
      }
      const done = await waitFor('done');
      assert.equal(done.approved, done.manualReview.image);
      assert.equal(done.manualReview.base, image);
      assert.equal(reviews, 4);
      assert.deepEqual(renders[3].images, [
        await cropReference(source, shot.cadBox),
        await cropReference(replacement, shot.birdBox),
      ]);
      assert.match(renders[3].prompt, /客厅垭口.*茶台/);
      assert.equal((await post(`/${id}/manual`, { revision, image, replacement })).status, 409);
    },
  );

test('shot cannot silently use a whole sheet, crop another room or omit its camera', () => {
  const room = { x: 0.4, y: 0.6 },
    good = {
      cadBox: [0.1, 0.2, 0.7, 0.8],
      birdBox: [0.2, 0.2, 0.8, 0.8],
      station: '入口',
      toward: '茶台',
      visible: '窗',
    };
  for (const bad of [{ cadBox: [0, 0, 1, 1] }, { cadBox: [0.6, 0.6, 0.8, 0.8] }, { station: '' }])
    assert.throws(() => parseShot(JSON.stringify({ ...good, ...bad }), room));
  assert.equal(
    verdict(
      JSON.stringify({ ...review, frame: { kind: 'unknown', observed: '模糊' } }),
      false,
      true,
    ).status,
    'unknown',
  );
  assert.throws(() => verdict(JSON.stringify(review), false, true));
});
