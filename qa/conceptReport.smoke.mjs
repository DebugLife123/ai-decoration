import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { chromium } from '@playwright/test';
import { normalizeReview } from '../src/features/designQuality/structureReview.ts';
const out=resolve('test-output/concept-report');await mkdir(out,{recursive:true});
await writeFile(resolve(out,'index.html'),'<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0"><div id="root"></div><script type="module" src="/test-output/concept-report/entry.tsx"></script></body></html>');
await writeFile(resolve(out,'entry.tsx'),`import React from 'react';import{createRoot}from'react-dom/client';import{MemoryRouter}from'react-router-dom';import WorkspacePage from '../../src/pages/WorkspacePage';import{useAppStore}from'../../src/stores/appStore';await useAppStore.getState().loadProjects();createRoot(document.getElementById('root')!).render(<MemoryRouter initialEntries={[sessionStorage.getItem('qa-route')||'/workspace']}><WorkspacePage/></MemoryRouter>);`);
const vite=await createServer({configFile:false,root:process.cwd(),plugins:[react()],define:{'import.meta.env.VITE_BUSINESS_API_URL':JSON.stringify('/mock-backend')},server:{host:'127.0.0.1',port:0}});await vite.listen();
const url=`http://127.0.0.1:${vite.httpServer.address().port}/test-output/concept-report/index.html`;
let browser,project,analysisCalls=0,generationCalls=0,request,remoteTask,taskCreates=0,failAsset=false;const errors=[],assets=new Map();const checks=normalizeReview({checks:['space','walls','openings','connections'].map(key=>({key,status:'pass',evidence:'测试结构证据'}))});
const rooms=[{name:'客厅',bounds:{x:.56,y:.45,width:.31,height:.35}},{name:'主卧',bounds:{x:.10,y:.50,width:.27,height:.33}},{name:'次卧1',bounds:{x:.10,y:.18,width:.25,height:.25}},{name:'次卧2',bounds:{x:.37,y:.49,width:.20,height:.30}},{name:'餐厅'},{name:'厨房'},{name:'卫生间'},{name:'玄关'}].map(r=>({...r,description:'按原图中的位置和门窗关系保留格局，配色与材质延续全屋。',status:'identified',adjacentTo:r.name==='客厅'?['餐厅']:[]}));
const fallback=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=','base64');
async function asset(name){try{return await readFile(resolve('test-output/report-ppt-review-20261130/assets',name));}catch{return fallback;}}
const plan=await asset('floorplan-original.png');const data=async name=>'data:image/'+(name.endsWith('png')?'png':'jpeg')+';base64,'+(await asset(name)).toString('base64');
const imageByRoom={'客厅':await data('living.jpg'),'主卧':await data('master.jpg'),'次卧1':await data('bedroom-north.jpg'),'次卧2':await data('bedroom-south.jpg')};const cover=await data('whole-home-birdseye-v1.png');
async function newPage(route='/workspace'){
 const context=await browser.newContext({viewport:{width:1500,height:1050},acceptDownloads:true});
 await context.addInitScript(({route})=>{sessionStorage.setItem('qa-route',route);sessionStorage.setItem('decoration-auth-session',JSON.stringify({accessToken:'test',issuedAt:Date.now(),expiresInSeconds:3600,user:{id:'concept-user',role:'PERSONAL_USER',accountType:'personal'}}));},{route});
 await context.route('**/mock-backend/**',async r=>{
  const path=new URL(r.request().url()).pathname;const method=r.request().method();
  if(path.endsWith('/assets')&&method==='POST'){
   const body=r.request().postDataBuffer();const boundary=r.request().headers()['content-type'].split('boundary=')[1];const begin=body.indexOf(Buffer.from('\r\n\r\n'))+4;const end=body.lastIndexOf(Buffer.from('\r\n--'+boundary));const id=crypto.randomUUID();assets.set(id,body.subarray(begin,end));return r.fulfill({json:{data:{id}}});
  }
  if(path.endsWith('/content')){if(failAsset)return r.fulfill({status:503});const id=path.split('/').at(-2);const bytes=assets.get(id)||plan;return r.fulfill({contentType:bytes[0]===255?'image/jpeg':'image/png',body:bytes});}
  if(/\/projects\/[^/]+$/.test(path)&&method==='PUT'){project=r.request().postDataJSON();return r.fulfill({json:{data:project}});}
  if(path.endsWith('/projects'))return r.fulfill({json:{data:project?[project]:[]}});
  if(path.endsWith('/renders')){taskCreates++;return r.fulfill({json:{data:{id:'concept-task'}}});}
  if(path.includes('/tasks/')&&method==='GET')return r.fulfill({json:{data:remoteTask||{}}});
  if(path.endsWith('/progress')){const update=r.request().postDataJSON();remoteTask={...remoteTask,stage:update.stage,totalRooms:update.totalRooms,...(update.partialResult?{result:update.partialResult}:{})};return r.fulfill({json:{data:{}}});} 
  return r.fulfill({json:{data:{}}});
 });
 await context.route('**/api/ai/analyze-floorplan',r=>{analysisCalls++;return r.fulfill({json:{analysis:'原图三间卧室、客餐厅及厨卫。',rooms}})});
 await context.route('**/api/ai/generate',r=>{generationCalls++;request=r.request().postDataJSON();return r.fulfill({json:{type:'floorplan',analysis:'全屋概念',cover,coverReview:checks,identifiedRooms:rooms,selectedRooms:request.selectedRooms,rooms:request.selectedRooms.map(name=>({name,description:'概念效果',imageUrl:imageByRoom[name]||imageByRoom['客厅'],review:checks}))}})});
 const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(20000);return page;
}
try{
 browser=await chromium.launch({headless:true,channel:process.env.PLAYWRIGHT_CHANNEL||'msedge'});
 let page=await newPage();await page.goto(url);await page.getByRole('button',{name:'关闭上传引导'}).click().catch(()=>{});
 await page.locator('input[type=file]').first().setInputFiles({name:'户型.png',mimeType:'image/png',buffer:plan});
 const start=page.getByRole('button',{name:'识别户型并选择空间',exact:true}).first();assert.equal(await start.isEnabled(),false);
 await page.getByRole('textbox',{name:'项目名称',exact:true}).fill('滨江壹号·王先生新居');await start.click();
 await page.getByRole('heading',{name:'确认本次出图范围'}).waitFor();assert.equal(analysisCalls,1);assert.equal(generationCalls,0);
 for(const name of ['客厅','主卧','次卧1','次卧2'])assert.equal(await page.getByRole('checkbox',{name,exact:true}).isChecked(),true);
 for(const name of ['餐厅','厨房','卫生间','玄关'])assert.equal(await page.getByRole('checkbox',{name,exact:true}).isChecked(),false);
 // Change the default selection, flush IndexedDB, and reload before any generation call.
 await page.getByRole('checkbox',{name:'次卧2',exact:true}).uncheck();
 await page.evaluate(async()=>{
  const {loadScopeDraft,scopeDraftKey}=await import('/src/features/conceptReport/scopeDraft.ts');
  const draft=await loadScopeDraft(scopeDraftKey('concept-user','floorplan:'));
  if(!draft || draft.selectedRooms.includes('次卧2')) throw new Error('范围草稿未保存');
 });
 await page.reload();await page.getByRole('heading',{name:'确认本次出图范围'}).waitFor();
 assert.equal(await page.getByRole('textbox',{name:'项目名称',exact:true}).inputValue(),'滨江壹号·王先生新居');
 assert.equal(await page.getByRole('checkbox',{name:'次卧2',exact:true}).isChecked(),false);
 assert.equal(analysisCalls,1);assert.equal(generationCalls,0);
 await page.getByRole('checkbox',{name:'次卧2',exact:true}).check();
 await page.screenshot({path:resolve(out,'scope-desktop.png'),fullPage:true});
 await page.getByRole('button',{name:'确认范围并生成方案',exact:true}).first().click();
 await page.getByRole('button',{name:'导出 PPT',exact:true}).waitFor();
 await page.waitForFunction(()=>document.body.textContent.includes('已保存到我的项目'));
 assert.deepEqual(request.selectedRooms,['客厅','主卧','次卧1','次卧2']);assert.equal(analysisCalls,1);assert.equal(generationCalls,1);assert.equal(project.name,'滨江壹号·王先生新居');assert.equal(project.versions[0].selectedRooms.length,4);assert.equal(project.versions[0].identifiedRooms.length,8);
 const id=project.id;
 await page.context().close();page=await newPage('/workspace?projectId='+id);await page.goto(url);
 await page.waitForFunction(()=>document.querySelector('input[aria-label="项目名称"]')?.value==='滨江壹号·王先生新居');
 assert.equal(await page.getByRole('textbox',{name:'项目名称',exact:true}).inputValue(),'滨江壹号·王先生新居');
 await page.getByRole('textbox',{name:'项目名称',exact:true}).fill('滨江壹号·评审定稿');await page.getByRole('button',{name:'保存项目名称',exact:true}).click();await page.waitForFunction(()=>!document.querySelector('input[aria-label="项目名称"]').disabled);assert.equal(project.name,'滨江壹号·评审定稿');
 await page.getByRole('button',{name:/查看.*汇报/}).first().click();await page.getByRole('button',{name:'导出 PPT',exact:true}).waitFor();await page.waitForFunction(()=>!Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='导出 PPT')?.disabled);
 assert.equal(await page.locator('.concept-pages article').count(),9);
 assert.ok(!(await page.locator('#concept-page-7').textContent()).includes('暂无色卡'));
 assert.ok((await page.locator('#concept-page-7').textContent()).includes('浅木色'));
 await page.locator('#concept-page-3').scrollIntoViewIfNeeded();await page.screenshot({path:resolve(out,'report-plan.png')});
 await page.locator('#concept-page-6').scrollIntoViewIfNeeded();await page.screenshot({path:resolve(out,'report-bedrooms.png')});
 for(const [button,ext] of [['导出 PPT','pptx'],['导出 PDF','pdf']]){
  const download=page.waitForEvent('download',{timeout:90000});await page.getByRole('button',{name:button,exact:true}).click();const d=await download;assert.ok(d.suggestedFilename().startsWith('滨江壹号·评审定稿'));await d.saveAs(resolve(out,'workflow-report.'+ext));
 }
 const browserDoc=await page.evaluate(async()=>{
  const images=[...document.querySelectorAll('.concept-pages article > img')];
  return Promise.all(images.map(async im=>{const svg=decodeURIComponent(im.src.split(',').slice(1).join(','));const image=new Image();await new Promise((resolve,reject)=>{image.onload=resolve;image.onerror=reject;image.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg)});const c=document.createElement('canvas');c.width=1600;c.height=900;c.getContext('2d').drawImage(image,0,0);return c.toDataURL('image/png')}));
 });
 for(let i=0;i<browserDoc.length;i++)await writeFile(resolve(out,`page-${String(i+1).padStart(2,'0')}.png`),Buffer.from(browserDoc[i].split(',')[1],'base64'));
 await page.setViewportSize({width:390,height:844});await page.locator('#concept-page-6').scrollIntoViewIfNeeded();await page.screenshot({path:resolve(out,'report-mobile.png')});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 await page.getByRole('button',{name:'返回工作台',exact:true}).click();
 // Failed assets must block both exports; retry must recover without model calls.
 failAsset=true;
 await page.evaluate(()=>{window.__originalFetch=window.fetch;window.fetch=(input,init)=>String(input).startsWith('blob:')?Promise.resolve(new Response('',{status:503})):window.__originalFetch(input,init);});
 await page.getByRole('button',{name:/查看.*汇报/}).first().click();
 await page.getByRole('button',{name:'重新加载素材',exact:true}).waitFor();
 assert.equal(await page.getByRole('button',{name:'导出 PPT',exact:true}).isEnabled(),false);
 assert.equal(await page.getByRole('button',{name:'导出 PDF',exact:true}).isEnabled(),false);
 failAsset=false;await page.evaluate(()=>{window.fetch=window.__originalFetch;delete window.__originalFetch;});await page.getByRole('button',{name:'重新加载素材',exact:true}).click();
 await page.waitForFunction(()=>!Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='导出 PPT')?.disabled);
 await page.getByRole('button',{name:'返回工作台',exact:true}).click();await page.context().close();
 page=await newPage('/workspace?projectId='+id);await page.goto(url);await page.getByRole('textbox',{name:'项目名称',exact:true}).waitFor();assert.equal(await page.getByRole('textbox',{name:'项目名称',exact:true}).inputValue(),'滨江壹号·评审定稿');assert.equal(analysisCalls,1);assert.equal(generationCalls,1);
 await page.context().close();
 // A task paused before scope confirmation must never generate all recognized rooms on reload.
 project={...project,id:'recovered-project',versions:[],tasks:[{id:'recovered-task',mode:'floorplan',style:'modern',prompt:'floor plan recognition',status:'generating',stage:'recognizing',startedAt:new Date().toISOString()}]};
 remoteTask={status:'RUNNING',stage:'recognizing',result:{analysis:'已识别八个空间',rooms,selectedRooms:['客厅','主卧'],scopeConfirmed:false}};
 page=await newPage('/workspace?projectId=recovered-project&taskId=recovered-task');await page.goto(url);
 await page.getByRole('heading',{name:'确认本次出图范围'}).waitFor();
 assert.equal(generationCalls,1);assert.equal(analysisCalls,1);
 assert.equal(await page.getByRole('checkbox',{name:'厨房',exact:true}).isChecked(),false);
 await page.getByRole('button',{name:'确认范围并生成方案',exact:true}).first().click();
 await page.waitForFunction(()=>document.body.textContent.includes('已保存到我的项目'));
 assert.deepEqual(request.selectedRooms,['客厅','主卧']);assert.equal(request.taskId,'recovered-task');
 assert.equal(generationCalls,2);assert.equal(analysisCalls,1);assert.equal(taskCreates,1);
 await page.context().close();
 // Recognition itself was interrupted: explicit retry stops at scope, then survives another reload.
 project={...project,id:'unrecognized-project',versions:[],tasks:[{...project.tasks[0],id:'unrecognized-task',status:'generating',stage:'recognizing'}]};
 remoteTask={status:'RUNNING',stage:'recognizing',result:{}};
 page=await newPage('/workspace?projectId=unrecognized-project&taskId=unrecognized-task');await page.goto(url);
 await page.getByRole('button',{name:'继续识别并确认范围',exact:true}).click();
 await page.getByRole('heading',{name:'确认本次出图范围'}).waitFor();
 assert.equal(analysisCalls,2);assert.equal(generationCalls,2);
 await page.getByRole('checkbox',{name:'次卧2',exact:true}).uncheck();
 await page.waitForFunction(async()=>{const {loadRunningSnapshot}=await import('/src/services/designHistory.ts');const snapshot=await loadRunningSnapshot('unrecognized-task');return snapshot?.stage==='awaiting-scope'&&!snapshot.selectedRooms.includes('次卧2');});
 await page.reload();await page.getByRole('heading',{name:'确认本次出图范围'}).waitFor();
 assert.equal(await page.getByRole('checkbox',{name:'次卧2',exact:true}).isChecked(),false);
 assert.equal(analysisCalls,2);assert.equal(generationCalls,2);
 await page.getByRole('button',{name:'确认范围并生成方案',exact:true}).first().click();
 await page.waitForFunction(()=>document.body.textContent.includes('已保存到我的项目'));
 assert.deepEqual(request.selectedRooms,['客厅','主卧','次卧1']);assert.equal(request.taskId,'unrecognized-task');
 assert.equal(taskCreates,1);assert.equal(analysisCalls,2);assert.equal(generationCalls,3);
 assert.deepEqual(errors,[]);console.log('PASS: name required, persisted preflight scope/reload, real style palettes, asset failure/retry, no duplicate recognition, selective generation, persistence/reopen, rename, nine pages, PPT/PDF download, responsive preview, interrupted task scope confirmation without a duplicate task.');
}finally{await browser?.close();await vite.close()}

