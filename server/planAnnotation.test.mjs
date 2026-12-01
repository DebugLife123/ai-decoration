import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer, request } from 'node:http';
import { generatePlanAnnotation, createAiGatewayPlugin } from './aiGateway.ts';
const config={baseUrl:'http://model.invalid',apiKey:'vision-key',imageApiKey:'image-key',visionModel:'vision',imageModel:'image',imageTimeoutMs:1000,reviewTimeoutMs:1000};
const floorPlan='data:image/png;base64,YQ==';
const rooms=[{id:'r1',name:'客厅',description:'原图客厅',bounds:null},{id:'r2',name:'卧室',description:'原图卧室',bounds:null}];
const rendered=()=>new Response(JSON.stringify({data:[{b64_json:'YW5ub3RhdGVk'}]}));
const reviewed=(pass=true)=>new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({structurePreserved:true,zonesVisible:true,routesValid:pass,reason:pass?'分区和动线完整':'箭头穿过墙线'})}}]}));
async function mocked(fetcher,work){const original=globalThis.fetch;globalThis.fetch=fetcher;try{await work();}finally{globalThis.fetch=original;}}
test('零坐标户型直接走图生图标记和视觉复核；使用独立模型密钥',async()=>{
 const paths=[];
 await mocked(async(url,init)=>{paths.push(url);if(url.endsWith('/images/edits')){assert.equal(init.headers.Authorization,'Bearer image-key');assert.equal(init.body.get('model'),'image');assert.ok(init.body.get('image') instanceof Blob);assert.match(init.body.get('prompt'),/不依赖外部坐标/);assert.match(init.body.get('prompt'),/E9DCC8/);return rendered();}assert.equal(init.headers.Authorization,'Bearer vision-key');const body=JSON.parse(init.body);assert.equal(body.messages[0].content.filter(c=>c.type==='image_url').length,2);return reviewed();},async()=>{assert.equal((await generatePlanAnnotation(config,floorPlan,rooms)).imageUrl,'data:image/png;base64,YW5ub3RhdGVk');assert.equal(paths.length,2);});
});
test('结构或动线复核失败自动修正一次，不要求用户重新生成',async()=>{
 let images=0,reviews=0;
 await mocked(async(url,init)=>{if(url.endsWith('/images/edits')){images++;if(images===2)assert.match(init.body.get('prompt'),/箭头穿过墙线/);return rendered();}return reviewed(++reviews===2);},async()=>{await generatePlanAnnotation(config,floorPlan,rooms);assert.equal(images,2);assert.equal(reviews,2);});
});
test('自动重试有上限，未通过的原图或标注不能当成成功',async()=>{
 let images=0;await mocked(async url=>url.endsWith('/images/edits')?(images++,rendered()):reviewed(false),async()=>{await assert.rejects(generatePlanAnnotation(config,floorPlan,rooms),/未通过/);assert.equal(images,2);});
});
test('临时图片接口故障自动恢复；鉴权失败不重复调用',async()=>{
 let images=0;await mocked(async url=>{if(url.endsWith('/images/edits'))return ++images===1?new Response('',{status:503}):rendered();return reviewed();},async()=>{await generatePlanAnnotation(config,floorPlan,rooms);assert.equal(images,2);});
 let calls=0;await mocked(async()=>{calls++;return new Response('',{status:401});},async()=>{await assert.rejects(generatePlanAnnotation(config,floorPlan,rooms));assert.equal(calls,1);});
});
test('非法输入不调用模型',async()=>{await mocked(()=>{throw new Error('should not call');},async()=>{await assert.rejects(generatePlanAnnotation(config,'http://other.invalid',rooms),/有效/);});});
function post(port,token,body){return new Promise((resolve,reject)=>{const req=request({host:'127.0.0.1',port,path:'/api/ai/annotate-floorplan',method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})}},res=>{const chunks=[];res.on('data',c=>chunks.push(c));res.on('end',()=>resolve({status:res.statusCode,body:JSON.parse(Buffer.concat(chunks).toString())}));});req.on('error',reject);req.end(JSON.stringify(body));});}
test('自动标注端点需要登录，合并重复请求，跨账号隔离且没有额外积分操作',async()=>{
 let images=0,wallet=0;const routes=[];
 createAiGatewayPlugin({BACKEND_URL:'http://backend.invalid',AI_BASE_URL:config.baseUrl,CODEX2API_API_KEY:config.apiKey,AI_IMAGE_API_KEY:config.imageApiKey,AI_IMAGE_MODEL:'image',AI_VISION_MODEL:'vision'}).configureServer({middlewares:{use:(path,handler)=>routes.push([path,handler])}});
 const server=createServer((req,res)=>{const route=routes.find(([path])=>path===req.url);route[1](req,res,()=>res.writeHead(404).end());});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{await mocked(async(url,init)=>{if(url.includes('/internal/wallet/')){wallet++;throw new Error('unexpected charge');}if(url.endsWith('/auth/me'))return new Response(JSON.stringify({data:{id:init.headers.Authorization,displayName:'user',role:'PERSONAL_USER'}}));if(url.endsWith('/images/edits')){images++;return rendered();}return reviewed();},async()=>{
 const port=server.address().port;const input={floorPlan,rooms};assert.equal((await post(port,null,input)).status,401);assert.equal(images,0);
 const results=await Promise.all([post(port,'a',input),post(port,'a',input)]);assert.ok(results.every(r=>r.status===200),JSON.stringify(results));assert.equal(images,1);await post(port,'a',input);assert.equal(images,1);await post(port,'b',input);assert.equal(images,2);assert.equal(wallet,0);
 });}finally{await new Promise(resolve=>server.close(resolve));}
});

test('上游返回同一张原图也不能通过，自动尝试后明确失败',async()=>{let calls=0;await mocked(async()=>{calls++;return new Response(JSON.stringify({data:[{b64_json:'YQ=='}]}));},async()=>{await assert.rejects(generatePlanAnnotation(config,floorPlan,rooms),/未标注的原图/);assert.equal(calls,2);});});
