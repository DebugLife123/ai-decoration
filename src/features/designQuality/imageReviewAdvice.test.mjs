import assert from 'node:assert/strict';
import { test } from 'node:test';
import { imageReviewAdvice } from './imageReviewAdvice.ts';
import { normalizeReview, reviewKeys, unknownReview } from './structureReview.ts';
const review = (status, extra={}) => ({...normalizeReview({checks: reviewKeys.map(key=>({key,status,evidence:'原始户型实墙与连通证据'.repeat(70),location:'门洞旁',source:'both',suggestion:'修复选区，保留走廊'}))}),reviewAttempts:3,correctionAttempts:2,manualAttention:true,...extra});

test('only unresolved images with results from the correction loop receive advice',()=>{
  assert.equal(imageReviewAdvice('客厅'),undefined);
  assert.equal(imageReviewAdvice('客厅',review('pass')),undefined);
  assert.equal(imageReviewAdvice('客厅',review('fail',{manualAttention:undefined})),undefined);
});
test('copiable prompt preserves each actionable item, is bounded, and keeps reference safeguards',()=>{
  const checked=review('fail');
  checked.checks.forEach((check,i)=>{check.location=`位置${i}`;check.evidence=`问题${i}`;});
  checked.checks[3].status='unknown';
  const advice=imageReviewAdvice('客厅',checked);
  assert.equal(advice.issues.length,4);
  assert.equal(advice.issues[0].reference,'原始户型图与全屋鸟瞰');
  assert.match(advice.prompt,/位置0：.*问题0.*位置1：.*问题1.*位置2：.*问题2/s);
  assert.doesNotMatch(advice.prompt,/问题3/);
  assert.match(advice.prompt,/不新增无依据的门窗或通路/);
  assert.ok(imageReviewAdvice('客厅',review('fail')).prompt.length<=600);
  const overview=imageReviewAdvice('全屋总览',checked);
  assert.doesNotMatch(overview.prompt,/全屋鸟瞰|两份参考/);
  assert.equal(overview.issues[0].reference,'原始户型图');
});
test('unverifiable items remain a check, never a speculative modification',()=>{
  const advice=imageReviewAdvice('客厅',review('unknown'));
  assert.equal(advice.prompt,undefined);assert.equal(advice.issues[0].status,'unknown');
  const absent=imageReviewAdvice('客厅',{...unknownReview(),manualAttention:true,reviewAttempts:3});
  assert.deepEqual(absent.issues,[]);assert.equal(absent.useFallback,true);
});
