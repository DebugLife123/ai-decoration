import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeFloorPlanRequest, localizePlanRooms, normalizedRoomBounds, roomsFrom } from './aiGateway.ts';
const config = {baseUrl:'https://test.invalid', apiKey:'test', visionModel:'vision', imageModel:'image', analysisTimeoutMs:1000};
const box = {x:.1,y:.2,width:.3,height:.4};
const sample = ['阳台','客厅','卧室','厨房','餐厅','卫生间'].map((name,i)=>({id:`r${i+1}`,name,description:`${name}位于客厅附近`,status:'confirmed',evidence:[{type:'label',detail:name}],bounds:null,adjacentTo:[`r${(i+1)%6+1}`]}));
const response = rooms => new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({rooms})}}]}));
async function mocked(fetcher, work) { const old=globalThis.fetch; globalThis.fetch=fetcher; try { await work(); } finally { globalThis.fetch=old; } }
test('normalized coordinates accept numeric strings but reject missing, zero, pixel units and overflow',()=>{
 assert.deepEqual(normalizedRoomBounds({x:'0.1',y:'0.2',width:'0.3',height:'0.4'}),box);
 for(const raw of [null,{},[],{...box,x:''},{...box,x:true},{...box,width:0},{...box,x:.9},{x:10,y:20,width:30,height:40}]) assert.equal(normalizedRoomBounds(raw),null);
});
test('neighbor names in descriptions never steal a room category or produce 客厅2',()=>{
 assert.deepEqual(roomsFrom(JSON.stringify({rooms:sample})).map(r=>r.name),sample.map(r=>r.name));
});
test('production-shaped null geometry triggers one localization and persists it in JSON and rooms',async()=>{
 let calls=0;
 await mocked(async(_url,init)=>{ calls++; const body=JSON.parse(init.body); assert.ok(!String(_url).includes('images'));
  if(calls===1) return response(sample);
  assert.match(body.messages[0].content[0].text,/只做原始户型图的空间定位/);
  return response(sample.map((_,i)=>({id:`loc_${i}`,bounds:box,adjacentTo:[`loc_${(i+1)%6}`]})));
 },async()=>{const result=await analyzeFloorPlanRequest(config,{floorPlan:'data:image/png;base64,YQ=='}); assert.equal(calls,2);assert.ok(result.rooms.every(r=>r.bounds));assert.deepEqual(JSON.parse(result.analysis).rooms,result.rooms);assert.equal(result.rooms[0].adjacentTo[0],'r2');});
});
test('complete geometry needs no second analysis',async()=>{
 let calls=0; await mocked(async()=>{calls++;return response(sample.map(r=>({...r,bounds:box})));},async()=>{await analyzeFloorPlanRequest(config,{floorPlan:'x'});assert.equal(calls,1);});
});
test('failed localization leaves explicit missing geometry, not fabricated fallback rectangles',async()=>{
 let calls=0; await mocked(async()=>{calls++;return calls===1?response(sample):response([]);},async()=>{const result=await analyzeFloorPlanRequest(config,{floorPlan:'x'});assert.equal(calls,2);assert.ok(result.rooms.every(r=>r.bounds===null));});
});
test('geometry repair preserves identities and existing boxes; rejects duplicate and unrecognized ids',async()=>{
 await mocked(async()=>response([{id:'loc_0',bounds:{...box,x:.2},adjacentTo:['loc_1','missing','loc_0']},{id:'loc_1',bounds:box},{id:'loc_1',bounds:box},{id:'r3',bounds:box}]),async()=>{
 const result=await localizePlanRooms(config,'x',sample.map((r,i)=>({...r,bounds:i===0?box:null})));
 assert.deepEqual(result[0].bounds,box);assert.deepEqual(result[0].adjacentTo,['r2']);assert.equal(result[1].bounds,null);assert.equal(result[2].bounds,null);assert.deepEqual(result.map(r=>r.name),sample.map(r=>r.name));
 });
});
test('explicit repair with no usable change fails instead of silently charging for empty annotations',async()=>{
 await mocked(async()=>response([]),async()=>{await assert.rejects(analyzeFloorPlanRequest(config,{floorPlan:'x',localizeRooms:sample}),/未获得新的有效/);});
});
