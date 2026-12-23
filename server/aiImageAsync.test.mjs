import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AcceptedImageTaskError, callImageAsync } from './aiGateway.ts';
const png = Buffer.from([137,80,78,71,13,10,26,10,0,0,0,0]);
const config = { imageMode: 'async', baseUrl: 'https://mock.invalid', apiKey: 'test', imageModel: 'mock', imageTimeoutMs: 10000, birdImageTimeoutMs: 10000 };
test('async edit submits once, polls upstream task, downloads URL and returns verified inline PNG', async () => {
  const original=globalThis.fetch; const calls=[]; let polls=0;
  globalThis.fetch=async(url,init)=>{ const target=String(url); calls.push({target,method:init.method}); if(target.endsWith('/images/edits/async')) return Response.json({id:'imgtask-test',status:'processing'},{status:202,headers:{'retry-after':'0'}}); if(target.endsWith('/images/tasks/imgtask-test')) return ++polls===1?Response.json({id:'imgtask-test',status:'processing'}):Response.json({id:'imgtask-test',status:'completed',image_url:'https://mock.invalid/image.png'}); if(target==='https://mock.invalid/image.png') return new Response(png,{status:200,headers:{'content-type':'image/png','content-length':String(png.length)}}); throw new Error('unexpected URL '+target); };
  try { const result=await callImageAsync(config,'/images/edits',{method:'POST',body:new FormData()},{stage:'designer-bird-image'}); assert.equal(result.imageUrl,'data:image/png;base64,'+png.toString('base64')); const dir=await mkdtemp(join(tmpdir(),'async-image-test-')); try { const target=join(dir,'saved.png'); await writeFile(target,Buffer.from(result.imageUrl.split(',')[1],'base64')); assert.deepEqual(await readFile(target),png); } finally { await rm(dir,{recursive:true,force:true}); } assert.equal(calls.filter(x=>x.target.endsWith('/images/edits/async')).length,1); assert.equal(calls.filter(x=>x.target.includes('/images/tasks/')).length,2); } finally {globalThis.fetch=original;}
});
test('failure after accepted submission is marked accepted so callers do not automatically regenerate', async()=>{ const original=globalThis.fetch; let submits=0; globalThis.fetch=async(url)=>{const target=String(url); if(target.endsWith('/images/edits/async')){submits++;return Response.json({task_id:'imgtask-failed',status:'processing'},{status:202,headers:{'retry-after':'0'}});} if(target.endsWith('/images/tasks/imgtask-failed'))return Response.json({status:'failed',http_status:500,error:'provider failed'}); throw new Error('unexpected URL '+target);}; try {await assert.rejects(callImageAsync(config,'/images/edits',{method:'POST',body:new FormData()}),e=>e instanceof AcceptedImageTaskError&&e.accepted&&/500/.test(e.message)); assert.equal(submits,1);} finally{globalThis.fetch=original;} });


test('completed task uses validated inline base64 without fetching an image URL', async()=>{
  const original=globalThis.fetch; const bytes=Buffer.from([137,80,78,71,13,10,26,10,1,2,3]); let imageFetches=0;
  globalThis.fetch=async(url)=>{const target=String(url); if(target.endsWith('/images/edits/async')) return Response.json({id:'imgtask-inline',status:'processing'},{status:202,headers:{'retry-after':'0'}}); if(target.endsWith('/images/tasks/imgtask-inline')) return Response.json({status:'completed',result:{data:[{b64_json:bytes.toString('base64')}]}}); imageFetches++; throw new Error('unexpected image fetch');};
  try { const result=await callImageAsync(config,'/images/edits',{method:'POST',body:new FormData()}); assert.equal(result.imageUrl,'data:image/png;base64,'+bytes.toString('base64')); assert.equal(imageFetches,0); } finally { globalThis.fetch=original; }
});

test('async image download follows a bounded HTTPS CDN redirect', async()=>{
  const original=globalThis.fetch; const calls=[];
  globalThis.fetch=async(url)=>{const target=String(url);calls.push(target);if(target.endsWith('/images/edits/async'))return Response.json({id:'imgtask-redirect',status:'processing'},{status:202,headers:{'retry-after':'0'}});if(target.endsWith('/images/tasks/imgtask-redirect'))return Response.json({status:'completed',image_url:'https://mock.invalid/image.png'});if(target==='https://mock.invalid/image.png')return new Response(null,{status:302,headers:{location:'https://cdn.mock.invalid/final.png'}});if(target==='https://cdn.mock.invalid/final.png')return new Response(png,{status:200,headers:{'content-type':'image/png'}});throw new Error('unexpected URL '+target);};
  try {const result=await callImageAsync(config,'/images/edits',{method:'POST',body:new FormData()});assert.equal(result.imageUrl,'data:image/png;base64,'+png.toString('base64'));assert.equal(calls.filter(x=>x==='https://cdn.mock.invalid/final.png').length,1);} finally {globalThis.fetch=original;}
});

test('transient image download failure retries the completed task URL without resubmitting', async()=>{
  const original=globalThis.fetch; let submits=0,downloads=0;
  globalThis.fetch=async(url)=>{const target=String(url);if(target.endsWith('/images/edits/async')){submits++;return Response.json({id:'imgtask-retry',status:'processing'},{status:202,headers:{'retry-after':'0'}});}if(target.endsWith('/images/tasks/imgtask-retry'))return Response.json({status:'completed',image_url:'https://mock.invalid/retry.png'});if(target==='https://mock.invalid/retry.png'){downloads++;if(downloads===1)throw new Error('temporary socket reset');return new Response(png,{status:200,headers:{'content-type':'image/png'}});}throw new Error('unexpected URL '+target);};
  try {const result=await callImageAsync(config,'/images/edits',{method:'POST',body:new FormData()});assert.equal(result.imageUrl,'data:image/png;base64,'+png.toString('base64'));assert.equal(submits,1);assert.equal(downloads,2);} finally {globalThis.fetch=original;}
});

test('async image download refuses non-HTTPS redirect targets', async()=>{
  const original=globalThis.fetch;globalThis.fetch=async(url)=>{const target=String(url);if(target.endsWith('/images/edits/async'))return Response.json({id:'imgtask-insecure',status:'processing'},{status:202,headers:{'retry-after':'0'}});if(target.endsWith('/images/tasks/imgtask-insecure'))return Response.json({status:'completed',image_url:'https://mock.invalid/image.png'});if(target==='https://mock.invalid/image.png')return new Response(null,{status:302,headers:{location:'http://mock.invalid/image.png'}});throw new Error('redirect target must not be fetched');};
  try {await assert.rejects(callImageAsync(config,'/images/edits',{method:'POST',body:new FormData()}),e=>e instanceof AcceptedImageTaskError&&e.accepted&&/HTTPS/.test(String(e.cause?.message)));} finally {globalThis.fetch=original;}
});


test('completed task returns HTTPS image URL to browser without gateway download when enabled', async()=>{
  const original=globalThis.fetch; const calls=[];
  globalThis.fetch=async(url,init)=>{const target=String(url);calls.push(target);if(target.endsWith('/images/edits/async'))return Response.json({id:'imgtask-url',status:'processing'},{status:202,headers:{'retry-after':'0'}});if(target.endsWith('/images/tasks/imgtask-url'))return Response.json({status:'completed',image_url:'https://images.cdn.example/generated.png?sig=temporary'});throw new Error('gateway must not fetch the image URL: '+target);};
  try {const result=await callImageAsync({...config,imageDeliveryMode:'remote-url'},'/images/edits',{method:'POST',body:new FormData()},{imageDelivery:'remote-url'});assert.equal(result.imageUrl,'https://images.cdn.example/generated.png?sig=temporary');assert.equal(result.delivery,'remote-url');assert.equal(calls.length,2);assert.equal(calls.some(url=>url.includes('cdn.example')),false);} finally {globalThis.fetch=original;}
});

test('remote URL mode still prefers inline base64 from the completed task', async()=>{
  const original=globalThis.fetch; const bytes=Buffer.from([137,80,78,71,13,10,26,10,1,2]);let imageFetches=0;
  globalThis.fetch=async(url)=>{const target=String(url);if(target.endsWith('/images/edits/async'))return Response.json({id:'imgtask-url-b64',status:'processing'},{status:202,headers:{'retry-after':'0'}});if(target.endsWith('/images/tasks/imgtask-url-b64'))return Response.json({status:'completed',result:{data:[{b64_json:bytes.toString('base64'),url:'https://cdn.example/image.png'}]}});imageFetches++;throw new Error('unexpected image fetch');};
  try {const result=await callImageAsync({...config,imageDeliveryMode:'remote-url'},'/images/edits',{method:'POST',body:new FormData()},{imageDelivery:'remote-url'});assert.equal(result.imageUrl,'data:image/png;base64,'+bytes.toString('base64'));assert.equal(result.delivery,undefined);assert.equal(imageFetches,0);} finally {globalThis.fetch=original;}
});
