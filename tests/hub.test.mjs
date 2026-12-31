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
  const old=new DatabaseSync(file);old.exec("DROP TABLE room_mock_guests; DROP TABLE room_labels; DROP TABLE room_reviews; PRAGMA user_version=2");old.close();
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

test("fixed Mock participants join only the selected room and never acquire review or Codex powers",()=>fixture(":memory:",async({post,get})=>{
  const a=(await(await post(api,roomInput)).json()).room.id;
  const b=(await(await post(api,{name:"別室",requestId:"b"})).json()).room.id;
  const path=id=>api+"/"+id+"/mock-participants", messages=id=>api+"/"+id+"/messages";
  const roster=async id=>(await(await get(path(id))).json());
  const before=await roster(a);
  assert.equal(before.members.length,4);assert.equal(before.candidates.length,4);
  assert.ok(before.candidates.every(c=>!c.joined&&c.name.endsWith("(Mock)")));
  const grok=before.candidates.find(c=>c.name==="Grok (Mock)");
  const cmd={candidateId:grok.id};
  assert.equal((await post(messages(a),{requestId:"pre",text:"試験",targets:[grok.id]})).status,400);
  for(const bad of [cmd,{candidateId:"grok"},{candidateId:b+":demo-real"},{candidateId:b+":codex"},{...cmd,role:"reviewer"},{candidateId:"https://invalid.example"}])
    assert.equal((await post(path(b),bad)).status,400);
  assert.equal((await post(path(a),cmd,{Origin:"null"})).status,403);
  assert.equal((await post(path(a)+"?x=1",cmd)).status,400);
  assert.deepEqual((await Promise.all([post(path(a),cmd),post(path(a),cmd),post(path(a),cmd)])).map(r=>r.status).sort(),[200,200,201]);
  const now=await roster(a);assert.equal(now.members.length,5);assert.equal(now.candidates.filter(c=>c.joined).length,1);
  assert.deepEqual((await(await get(api+"/"+a+"/members?include=codex")).json()).members,before.members);
  assert.equal((await roster(b)).members.length,4);
  assert.deepEqual((await(await get(messages(a))).json()).messages,[]);
  const literal=(await(await post(messages(a),{requestId:"literal",text:"@Grok (Mock)",targets:[]})).json()).messages;
  assert.equal(literal.length,1);assert.equal(literal[0].kind,"human");
  const send={requestId:"send",text:"合成テスト",targets:[grok.id,grok.id]};
  const reply=(await(await post(messages(a),send)).json()).messages;
  assert.deepEqual(reply.map(m=>m.senderId),["owner",grok.id]);assert.equal(reply[1].replyTo,reply[0].id);
  assert.deepEqual(reply[1].targets,[]);assert.equal(reply[0].job,undefined);
  assert.deepEqual((await(await post(messages(a),send)).json()).messages,reply);
  assert.equal((await post(messages(b),send)).status,400);
  const board=api+"/"+a+"/review-board";
  assert.equal((await post(board+"/labels",{memberId:grok.id,label:"レビュー",revision:0})).status,200);
  assert.equal((await post(board+"/requests",{requestId:"r",sourceId:reply[0].id,targetId:grok.id,type:"review"})).status,400);
  for(const c of before.candidates)await post(path(a),{candidateId:c.id});
  assert.equal((await roster(a)).members.length,8);assert.equal((await roster(b)).members.length,4);
}));

test("v3 migration preserves old history and operation IDs; joined Mock survives a second open",()=>temporary(async file=>{
  let db=openStore(file),room,msg;
  const send={requestId:"old",text:"保持",targets:[]};
  try{room=db.createRoom(roomInput).room.id;msg=db.send(room,send).messages[0];}finally{db.close();}
  const old=new DatabaseSync(file);
  try{old.exec("DROP TABLE room_mock_guests; PRAGMA user_version=3");}finally{old.close();}
  const member=room+":demo-muse";
  db=openStore(file);
  try{
    assert.equal(db.roster(room).members.length,4);
    assert.deepEqual(db.send(room,send).messages,[msg]);
    assert.equal(db.joinMock(room,{candidateId:member}).duplicate,false);
    db.reviews.setLabel(room,{memberId:member,label:"PM",revision:0});
    assert.equal(db.send(room,{requestId:"new",text:"合成",targets:[member]}).messages[1].senderId,member);
  }finally{db.close();}
  db=openStore(file);
  try{
    assert.equal(db.joinMock(room,{candidateId:member}).duplicate,true);
    assert.equal(db.roster(room).members.filter(m=>m.id===member).length,1);
    const p=db.reviews.get(room).people.find(m=>m.id===member);
    assert.equal(p.label,"PM");assert.equal(p.role,"guest-mock");
    assert.deepEqual(db.history(room,0,4).messages.map(m=>m.senderId),["owner","owner",member]);
    assert.deepEqual(db.send(room,send).messages,[msg]);
  }finally{db.close();}
}));

test("leave/rejoin uses room-scoped revisions; saved send replays without making a second reply",()=>fixture(":memory:",async({get,post})=>{
  const a=(await(await post(api,roomInput)).json()).room.id;
  const b=(await(await post(api,{requestId:"second",name:"別の部屋"})).json()).room.id;
  const member=a+":demo-grok",url=api+"/"+a+"/mock-participants",msg=api+"/"+a+"/messages";
  const payload=(joined,revision)=>({candidateId:member,joined,revision});
  const step=(joined,revision)=>post(url,payload(joined,revision));
  assert.equal((await step(false,0)).status,200);
  for(const bad of [{...payload(false,0),candidateId:"owner"},{...payload(false,0),candidateId:a+":codex"},
      {...payload(false,0),candidateId:b+":demo-grok"},payload(false,-1),payload("false",0)])
    assert.equal((await post(url,bad)).status,400);
  const joined=await(await step(true,0)).json();assert.equal(joined.revision,1);
  const send={requestId:"saved",text:"内容",targets:[member],targetRevisions:{[member]:1}};
  const saved=(await(await post(msg,send)).json()).messages;assert.equal(saved.length,2);
  const legacy={requestId:"old-client",text:"旧版",targets:[member]};
  const old=(await(await post(msg,legacy)).json()).messages;
  const board=api+"/"+a+"/review-board";
  assert.equal((await post(board+"/labels",{memberId:member,label:"PM",revision:0})).status,200);
  const req={requestId:"review",sourceId:saved[0].id,targetId:a+":reviewer",type:"review"};
  const review=(await(await post(board+"/requests",req)).json()).id;
  const left=await Promise.all([step(false,1),step(false,1),step(false,1)]);
  assert.deepEqual(left.map(r=>r.status).sort(),[200,200,201]);
  assert.equal((await(await get(url)).json()).revision,2);
  assert.deepEqual((await(await post(msg,send)).json()).messages,saved);
  assert.deepEqual((await(await post(msg,legacy)).json()).messages,old);
  for(const input of [{...send,requestId:"stale"},{...legacy,requestId:"old-new"}]){
    const rejected=await post(msg,input);assert.equal(rejected.status,409);assert.equal((await rejected.json()).error,"mock_left");
  }
  assert.equal((await post(url,{candidateId:member})).status,409); // delayed add from v4
  assert.equal((await step(true,0)).status,409);
  const people=(await(await get(board)).json()).people;
  assert.equal(people.find(p=>p.id===member).active,false);assert.equal(people.find(p=>p.id===member).label,"PM");
  assert.equal((await post(board+"/labels",{memberId:member,label:"レビュー",revision:1})).status,409);
  assert.equal((await post(board+"/requests",{...req,targetId:member,requestId:"bad"})).status,400);
  assert.equal((await(await get(board)).json()).reviews[0].id,review);
  const again=await Promise.all([step(true,2),step(true,2)]);
  assert.deepEqual(again.map(r=>r.status).sort(),[200,201]);assert.equal((await step(false,1)).status,409);
  assert.equal((await post(msg,{...send,requestId:"wrong-generation"})).status,409);
  // A v4 client cannot establish that a target was selected after rejoining.
  const before=(await(await get(msg)).json()).messages;
  assert.equal(before.length,4);
  for(const targets of [[member],[a+":writer",member]]){
    const rejected=await post(msg,{...legacy,requestId:"fresh-old-format",targets});
    assert.equal(rejected.status,409);assert.equal((await rejected.json()).error,"mock_membership_changed");
  }
  const replay=await post(msg,legacy);
  assert.equal(replay.status,200);assert.deepEqual((await replay.json()).messages,old);
  assert.deepEqual((await(await get(msg)).json()).messages,before);
  assert.equal((await post(msg,{...send,requestId:"fresh",targetRevisions:{[member]:3}})).status,201);
  assert.equal((await(await get(msg)).json()).messages.length,6);
  assert.equal((await(await get(api+"/"+b+"/mock-participants")).json()).revision,0);
}));
test("v4 joined participants migrate as active and leave/rejoin survive reopen without rewriting history",()=>temporary(async file=>{
  let store=openStore(file),id,guest,original;
  try{id=store.createRoom(roomInput).room.id;guest=id+":demo-muse";store.joinMock(id,{candidateId:guest});
    original=store.send(id,{requestId:"old",text:"以前",targets:[guest]}).messages;
    store.reviews.setLabel(id,{memberId:guest,label:"実装",revision:0});
  }finally{store.close();}
  const old=new DatabaseSync(file);
  try{old.exec("ALTER TABLE room_mock_guests DROP COLUMN active; ALTER TABLE room_mock_guests DROP COLUMN revision; PRAGMA user_version=4");}finally{old.close();}
  for(const [expected,next] of [[1,false],[2,true],[3,null]]){
    store=openStore(file);
    try{
      const r=store.roster(id), c=r.candidates.find(c=>c.id===guest);
      assert.equal(r.revision,expected);assert.equal(c.joined,expected!==2);
      const p=store.reviews.get(id).people.find(p=>p.id===guest);
      assert.equal(p.label,"実装");assert.equal(p.active,c.joined);
      assert.deepEqual(store.history(id,0,10).messages,original);
      if(next!==null)assert.equal(store.joinMock(id,{candidateId:guest,joined:next,revision:expected}).revision,expected+1);
    }finally{store.close();}
  }
}));
