import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openStore } from "../apps/hub/store.mjs";
import { createHubServer } from "../apps/hub/http.mjs";

const roomInput={name:" 試験室 ",requestId:"room-1"};
async function temporary(fn) {
  const dir=await mkdtemp(join(tmpdir(),"yoriai-hub-test-"));
  try {await fn(join(dir,"test.sqlite"));} finally {await rm(dir,{recursive:true,force:true});}
}
async function fixture(path,fn) {
  const store=openStore(path),s=createHubServer(store).listen(0,"127.0.0.1");
  try {
    await once(s,"listening");
    const origin="http://127.0.0.1:"+s.address().port;
    const get=async(path,headers)=>fetch(origin+path,{headers});
    const post=async(path,payload,overrides={})=>fetch(origin+path,{method:"POST",
      headers:{"Content-Type":"application/json",Origin:origin,...overrides},
      body:typeof payload==="string"?payload:JSON.stringify(payload)});
    await fn({get,post,origin});
  } finally {await new Promise(resolve=>s.close(resolve));store.close();}
}
const api="/api/rooms";
test("SQLite reopens with rooms, history and stable idempotent replays",()=>temporary(async path=>{
  let room,msg;
  await fixture(path,async({post,get})=>{
    const create=await post(api,roomInput);assert.equal(create.status,201);
    room=(await create.json()).room;assert.equal(room.name,"試験室");
    assert.equal((await post(api,{...roomInput,name:"different"})).status,409);
    const people=(await (await get(api+"/"+room.id+"/members")).json()).members;
    assert.equal(people.length,3);
    const target=people[1].id;
    msg={requestId:"inv-1",text:" 作成して ",targets:[target,target]};
    const sent=await post(api+"/"+room.id+"/messages",msg);
    assert.equal(sent.status,201);
    const res=await sent.json();assert.deepEqual(res.messages.map(m=>m.seq),[1,2]);
    assert.deepEqual(res.messages.map(m=>m.kind),["human","mock"]);
    assert.equal(res.messages[1].replyTo,res.messages[0].id);
    assert.deepEqual(res.messages[0].targets,[target]);
    msg.targets=[target];msg.text=msg.text.trim();
    await post(api+"/"+room.id+"/messages",{requestId:"inv-2",text:"@reviewer",targets:[]});
  });
  await fixture(path,async({post,get})=>{
    assert.deepEqual((await (await get(api)).json()).rooms,[room]);
    assert.equal((await post(api,roomInput)).status,200);
    const path=api+"/"+room.id+"/messages";
    const again=await post(path,msg);assert.equal(again.status,200);
    const replay=await again.json();assert.equal(replay.duplicate,true);
    assert.deepEqual(replay.messages.map(m=>m.seq),[1,2]);
    assert.equal((await post(path,{...msg,text:"other"})).status,409);
    const history=await (await get(path)).json();
    assert.equal(history.messages.length,3);assert.deepEqual(history.messages.slice(0,2),replay.messages);
    assert.equal(history.messages[2].kind,"human");
    const p=await (await get(path+"?limit=2")).json();assert.equal(p.hasMore,true);
    const tail=await (await get(path+"?after="+p.after)).json();assert.deepEqual(tail.messages,[history.messages[2]]);
  });
}));
test("room scope, unknown targets and actor claims reject without partial writes",()=>fixture(":memory:",async({post,get})=>{
  const first=(await (await post(api,roomInput)).json()).room;
  const second=(await (await post(api,{name:"別室",requestId:"room-2"})).json()).room;
  const a=api+"/"+first.id,b=api+"/"+second.id;
  const members=(await (await get(a+"/members")).json()).members;
  const send={text:"hello",requestId:"s",targets:[members[1].id,members[2].id]};
  assert.equal((await post(a+"/messages",send)).status,201);
  assert.equal((await post(b+"/messages",send)).status,400);
  assert.equal((await post(b+"/messages",{...send,targets:[],senderId:"owner"})).status,400);
  assert.equal((await post(b+"/messages",{...send,targets:["owner"]})).status,400);
  assert.deepEqual((await (await get(b+"/messages")).json()).messages,[]);
  assert.equal((await post(b+"/messages",{...send,targets:[]})).status,201);
  assert.equal((await (await get(a+"/messages")).json()).messages.length,3);
  assert.equal((await (await get(b+"/messages")).json()).messages.length,1);
}));
test("concurrent requests create one group of messages",()=>fixture(":memory:",async({post,get})=>{
  const room=(await (await post(api,roomInput)).json()).room;
  const path=api+"/"+room.id+"/messages",input={requestId:"same",text:"one",targets:[room.id+":writer"]};
  const replies=await Promise.all([post(path,input),post(path,input),post(path,input)]);
  assert.deepEqual(replies.map(r=>r.status).sort(),[200,200,201]);
  assert.equal((await (await get(path)).json()).messages.length,2);
}));
test("Host, Origin and input boundary; no mutation on rejection",()=>fixture(":memory:",async({get,post,origin})=>{
  assert.equal((await get("/healthz")).status,200);
  // node:http exposes an explicit Host override independently of fetch defaults.
  const {request}=await import("node:http");
  const hostStatus=await new Promise((resolve,reject)=>{
    const q=request(origin+"/healthz",{headers:{Host:"elsewhere.invalid"}},r=>{r.resume();resolve(r.statusCode);});
    q.once("error",reject);q.end();
  });
  assert.equal(hostStatus,403);
  assert.equal((await post(api,roomInput,{Origin:"null"})).status,403);
  assert.equal((await get(api,{Origin:"https://other.invalid"})).status,403);
  assert.equal((await post(api,roomInput,{"Content-Type":"text/plain"})).status,415);
  assert.equal((await post(api,"x".repeat(17000))).status,413);
  assert.equal((await post(api,"{bad")).status,400);
  for(const invalid of [null,[],{name:"",requestId:"x"},{...roomInput,requester:"other"},{...roomInput,requestId:"／"}])
    assert.equal((await post(api,invalid)).status,400);
  assert.deepEqual((await (await get(api)).json()).rooms,[]);
}));
test("invalid pagination or missing room fail closed",()=>fixture(":memory:",async({get,post})=>{
  const room=(await (await post(api,roomInput)).json()).room;
  for(const query of ["after=-1","limit=0","limit=101","limit=2&limit=3","x=0","after=9999999999999999"])
    assert.equal((await get(api+"/"+room.id+"/messages?"+query)).status,400);
  assert.equal((await get(api+"/00000000-0000-0000-0000-000000000000/messages")).status,404);
}));
test("unrelated SQLite database and newer schema are left intact",()=>temporary(async path=>{
  const foreign=new DatabaseSync(path);foreign.exec("CREATE TABLE example(id INTEGER)");foreign.close();
  assert.throws(()=>openStore(path),/unsupported_database/);
  const check=new DatabaseSync(path);assert.equal(check.prepare("PRAGMA application_id").get().application_id,0);
  assert.equal(check.prepare("SELECT name FROM sqlite_schema").get().name,"example");
  check.exec("PRAGMA user_version=999");check.close();
  assert.throws(()=>openStore(path),/unsupported_database/);
}));

test("manual imports persist with owner provenance; never route or accept recipient fields",()=>temporary(async db=>{
  let a,b;
  const payload={requestId:"bridge",text:"  @codex\n返信 # % 📨  "};
  await fixture(db,async({get,post})=>{
    a=api+"/"+(await (await post(api,roomInput)).json()).room.id;
    b=api+"/"+(await (await post(api,{requestId:"other",name:"別室"})).json()).room.id;
    for (const extra of [{targets:[]},{to:"not-stored"},{senderId:"muse"},{provenance:"official"}]) {
      assert.equal((await post(a+"/manual-imports",{...payload,...extra})).status,400);
    }
    const r=await post(a+"/manual-imports",payload);assert.equal(r.status,201);
    const {messages}=await r.json();assert.equal(messages.length,1);
    assert.equal(messages[0].text,payload.text);assert.equal(messages[0].kind,"human");
    assert.equal(messages[0].provenance,"manual-muse");assert.deepEqual(messages[0].targets,[]);
    assert.ok(!messages[0].job);assert.deepEqual((await (await get(b+"/messages")).json()).messages,[]);
    assert.equal((await post(a+"/messages",{...payload,targets:[]})).status,409);
  });
  await fixture(db,async({get,post})=>{
    assert.equal((await post(a+"/manual-imports",payload)).status,200);
    assert.equal((await post(a+"/manual-imports",{...payload,text:"別本文"})).status,409);
    const {messages}=await(await get(a+"/messages")).json();
    assert.equal(messages.length,1);assert.equal(messages[0].provenance,"manual-muse");
    assert.equal(messages[0].text,payload.text);
  });
}));

test("roles are room-local presentation only; review sources and recipients must be explicit",()=>fixture(":memory:",async({post,get})=>{
  const a=(await(await post(api,roomInput)).json()).room.id;
  const b=(await(await post(api,{requestId:"b",name:"別室"})).json()).room.id;
  const base=id=>api+"/"+id+"/review-board";
  const create=(room,text)=>post(api+"/"+room+"/messages",{requestId:"src",text,targets:[]}).then(r=>r.json());
  const m=(await create(a,"@codex あなたはPMです")).messages[0], other=(await create(b,"別室")).messages[0];
  const read=async room=>(await(await get(base(room))).json());
  assert.equal((await read(a)).reviews.length,0);
  const p=(await read(a)).people.find(p=>p.role==="reviewer");
  const change={memberId:p.id,label:"PM",revision:p.revision};
  assert.equal((await post(base(a)+"/labels",change)).status,200);
  assert.equal((await post(base(a)+"/labels",change)).status,200);
  assert.equal((await post(base(b)+"/labels",change)).status,400);
  assert.equal((await read(b)).people.find(p=>p.role==="reviewer").label,"レビュー");
  assert.equal((await read(a)).people.find(m=>m.id===p.id).role,"reviewer");
  assert.equal((await post(base(a)+"/labels",{...change,label:"実装"})).status,409);
  const req={type:"review",sourceId:m.id,targetId:p.id,requestId:"review"};
  for(const [delta,status] of [[{sourceId:other.id},404],[{targetId:b+":reviewer"},400],[{targetId:a+":codex"},400],[{targetId:"owner"},400],[{type:"auto-review"},400],[{targets:[p.id]},400]]) {
    assert.equal((await post(base(a)+"/requests",{...req,...delta})).status,status);
  }
  const r=await post(base(a)+"/requests",req);assert.equal(r.status,201);const {id}=await r.json();
  assert.equal((await post(base(a)+"/requests",req)).status,200);
  assert.equal((await post(base(a)+"/requests",{...req,targetId:a+":writer"})).status,409);
  assert.equal((await read(b)).reviews.length,0);
  assert.equal((await post(base(b)+"/"+id+"/complete",{})).status,404);
  assert.equal((await post(base(a)+"/"+id+"/cancel",{})).status,200);
  assert.equal((await post(base(a)+"/"+id+"/cancel",{})).status,200);
  assert.equal((await post(base(a)+"/"+id+"/complete",{})).status,409);
  assert.equal((await(await get(api+"/"+a+"/messages")).json()).messages.length,1);
}));
test("v2 migration preserves old imports; explicit pending/completed survive restart and never emit twice",()=>temporary(async file=>{
  let room,source,rid,before;
  let store=openStore(file);
  try{
    room=store.createRoom(roomInput).room.id;
    before=store.importReply(room,{requestId:"prior",text:"@codex 合成返信"}).messages[0];source=before.id;
  }finally{store.close();}
  const old=new DatabaseSync(file);old.exec("DROP TABLE room_labels; DROP TABLE room_reviews; PRAGMA user_version=2");old.close();
  const req={type:"review",sourceId:source,targetId:room+":writer",requestId:"op"};
  store=openStore(file);
  try{
    assert.deepEqual(store.history(room,0,5).messages,[before]);
    store.reviews.setLabel(room,{memberId:"owner",label:"観察",revision:0});
    rid=store.reviews.create(room,req).id;
  }finally{store.close();}
  store=openStore(file);
  try{
    assert.equal(store.reviews.get(room).people[0].label,"観察");
    assert.equal(store.reviews.get(room).reviews[0].status,"pending");
    assert.equal(store.reviews.create(room,req).id,rid);
    const board=store.reviews.act(room,rid,"complete",{});
    const reply=store.history(room,0,10).messages[1];
    assert.equal(reply.replyTo,source);assert.equal(reply.id,board.reviews[0].responseId);
    assert.equal(reply.senderId,req.targetId);assert.equal(reply.kind,"mock");assert.deepEqual(reply.targets,[]);assert.ok(!reply.job);
  }finally{store.close();}
  store=openStore(file);
  try{
    assert.equal(store.reviews.create(room,req).board.reviews[0].status,"completed");
    assert.equal(store.reviews.act(room,rid,"complete",{}).reviews[0].status,"completed");
    assert.throws(()=>store.reviews.act(room,rid,"cancel",{}),e=>e.status===409);
    assert.equal(store.history(room,0,10).messages.length,2);
    assert.deepEqual(store.importReply(room,{requestId:"prior",text:"@codex 合成返信"}).messages,[before]);
  }finally{store.close();}
}));


test("keyset windows remain bounded, room-local and stable across appends and reopen",()=>temporary(async file=>{
  let a,b,ids=[],reviews=[],hCursor,rCursor;
  await fixture(file,async({get,post})=>{
    a=api+"/"+(await(await post(api,roomInput)).json()).room.id;
    b=api+"/"+(await(await post(api,{name:"別室",requestId:"other"})).json()).room.id;
    async function add(i){return (await(await post(a+"/messages",{requestId:"m"+i,text:"資料"+i,targets:[]})).json()).messages[0].id;}
    for(let i=0;i<8;i++)ids.push(await add(i));
    async function review(i){return (await(await post(a+"/review-board/requests",{requestId:"r"+i,type:"review",sourceId:ids[0],targetId:a.split("/").pop()+":reviewer"})).json()).id;}
    for(let i=0;i<6;i++)reviews.push(await review(i));
    const h=await(await get(a+"/history-window?limit=3")).json(), r=await(await get(a+"/review-board?limit=2")).json();
    assert.deepEqual(h.messages.map(x=>x.id),ids.slice(5));hCursor=h.nextBefore;
    assert.deepEqual(r.reviews.map(x=>x.id),reviews.slice(4).reverse());rCursor=r.nextBefore;
    assert.equal(r.reviews[0].sourceSeq,1);
    await add(8);await review(6);
    for(const [path,cursor] of [["history-window",hCursor],["review-board",rCursor]]) {
      for(const q of ["before=bad","limit=0","limit=-1","limit=101","limit=99999999","limit=1&limit=2","before="+cursor+"&before="+cursor,"surprise=x"])
        assert.equal((await get(a+"/"+path+"?"+q)).status,400,q);
      assert.equal((await get(b+"/"+path+"?before="+cursor)).status,404);
    }
  });
  await fixture(file,async({get})=>{
    let hc=hCursor,rc=rCursor;const h=[],r=[];
    while(hc){const p=await(await get(a+"/history-window?limit=3&before="+hc)).json();h.unshift(...p.messages.map(x=>x.id));hc=p.nextBefore;}
    while(rc){const p=await(await get(a+"/review-board?limit=2&before="+rc)).json();r.push(...p.reviews.map(x=>x.id));rc=p.nextBefore;}
    assert.deepEqual(h,ids.slice(0,5));assert.deepEqual(r,reviews.slice(0,4).reverse());
    assert.deepEqual((await(await get(a+"/messages?after=2&limit=2")).json()).messages.map(x=>x.id),ids.slice(2,4));
  });
}));

test("latest history reads existing high sequence numbers without raising the write quota",()=>temporary(async file=>{
  const store=openStore(file);
  let id,other;
  try {
    id=store.createRoom(roomInput).room.id;
    other=store.createRoom({name:"別室",requestId:"other"}).room.id;
  } finally {store.close();}
  // Isolated v3 fixture: sparse IDs above today's allowed write range.
  const db=new DatabaseSync(file);
  try {
    const add=db.prepare("INSERT INTO messages VALUES(?,?,?,'owner','human','fixture','[]',NULL,'2026-01-01')");
    for(const [room,seq,mid] of [[id,9999,"a"],[id,10001,"b"],[id,24000,"c"],[other,30000,"d"]])
      add.run(room,seq,mid);
  } finally {db.close();}
  const reopened=openStore(file);
  try {
    const latest=reopened.historyWindow(id,null,2);
    assert.deepEqual(latest.messages.map(m=>m.seq),[10001,24000]);
    assert.equal(latest.nextBefore,"b");
    const older=reopened.historyWindow(id,latest.nextBefore,2);
    assert.deepEqual(older.messages.map(m=>m.seq),[9999]);
    assert.equal(older.nextBefore,null);
    assert.throws(()=>reopened.historyWindow(id,"d",1),e=>e.status===404);
    assert.deepEqual(reopened.history(id,10000,2).messages.map(m=>m.id),["b","c"]);
    assert.throws(()=>reopened.send(id,{requestId:"still-full",text:"メモ",targets:[]}),e=>e.status===429);
  } finally {reopened.close();}
}));
