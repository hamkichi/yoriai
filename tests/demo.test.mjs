import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createDemoServer } from "../prototype/server.mjs";
async function withDemo(fn) {
  const s = createDemoServer();
  s.listen(0,"127.0.0.1");
  await once(s,"listening");
  const url = "http://127.0.0.1:"+s.address().port;
  const post = (payload, headers={}) => fetch(url+"/demo/messages",{
    method:"POST",headers:{"Content-Type":"application/json",Origin:url,...headers},
    body:JSON.stringify(payload)
  });
  try { await fn(url,post); } finally { await new Promise(resolve=>s.close(resolve)); }
}
test("Mock group target, duplicate, conflict",()=>withDemo(async(url,post)=>{
  const state=await (await fetch(url+"/demo/state")).json();
  assert.equal(state.mock,true);
  assert.equal(state.messages.length,0);
  const payload={requestId:"one",text:"テスト",targets:["muse-mock"]};
  const first=await post(payload);
  assert.equal(first.status,201);
  assert.deepEqual((await first.json()).messages.map(m=>m.senderId),["human","muse-mock"]);
  const second=await post(payload);
  assert.equal(second.status,200);
  assert.equal((await second.json()).messages.length,2);
  assert.equal((await post({...payload,text:"changed"})).status,409);
}));
test("Unselected ordinary @ text does not trigger",()=>withDemo(async(_url,post)=>{
  const result=await post({requestId:"two",text:"@Muse @Claude",targets:[]});
  assert.deepEqual((await result.json()).messages.map(m=>m.senderId),["human"]);
}));
test("Cross-origin, unknown target, impersonation rejected",()=>withDemo(async(url,post)=>{
  assert.equal((await post({requestId:"three",text:"x",targets:[]},{Origin:"https://evil.invalid"})).status,403);
  assert.equal((await post({requestId:"four",text:"x",targets:["unknown"]})).status,400);
  assert.equal((await post({requestId:"five",text:"x",targets:[],senderId:"muse-mock"})).status,400);
  assert.equal((await (await fetch(url+"/demo/state")).json()).messages.length,0);
}));
test("Static pages and safe response headers",()=>withDemo(async(url)=>{
  const r=await fetch(url);
  assert.equal(r.status,200);
  assert.match(r.headers.get("Content-Security-Policy"),/frame-ancestors 'none'/);
  assert.match(await r.text(),/YORIAI/);
  assert.equal((await fetch(url+"/unknown")).status,404);
}));
