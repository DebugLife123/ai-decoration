import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReportPages } from './report.ts';
import { analysis, design, makeReport, makeReview, tinyImage } from '../../../server/floorplanWorkflow/fixtures.mjs';

function completed() {
  return { id: 'test', stage: 'complete', style: '现代简约', analysis: structuredClone(analysis), design: structuredClone(design), report: makeReport(), acceptedIds: ['public', 'private'], omittedNames: [], results: ['public', 'private'].map(spaceId => ({ spaceId, image: tinyImage, status: 'pass', attempts: 1, review: makeReview() })) };
}
test('report pagination retains long Chinese copy within page limits', () => {
  const job = completed(); job.report.introduction = '温暖原木与明亮空间的设计说明。'.repeat(35);
  const pages = buildReportPages(job, tinyImage);
  assert.ok(pages.length > 7);
  assert.ok(pages.every(p => p.body.split('\n').length <= 16));
  assert.ok(pages.every(p => p.body.split('\n').every(line => Array.from(line).length <= 24)));
  const intro = pages.filter(p => p.title.startsWith('全屋装修设计方案')).map(p => p.body).join('').replaceAll('\n', '');
  assert.equal(intro, job.report.introduction);
});
test('partial reports disclose omissions and user confirmations even if model omits them', () => {
  const job = completed(); job.acceptedIds = ['public']; job.omittedNames = ['主卧']; job.results[0].confirmed = true; job.results[0].status = 'uncertain';
  const pages = buildReportPages(job, tinyImage);
  assert.equal(pages[0].title, '装修设计方案 · 部分空间');
  assert.equal(pages.some(p => p.title === '主卧'), false);
  const body = pages.map(p => p.body).join('').replaceAll('\n', '');
  assert.match(body, /未交付空间：主卧/); assert.match(body, /用户确认采用、AI未能可靠判断：客餐厅/);
  assert.ok(pages.some(p => p.subtitle.includes('经用户确认')));
});
test('incomplete jobs cannot export a finished report', () => {
  const job = completed(); job.stage = 'awaiting_review'; assert.throws(() => buildReportPages(job, tinyImage), /尚未/);
});
