import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate, setTimeout } from "node:timers/promises";
import { openStore } from "../apps/hub/store.mjs";
import { mergeMessages } from "../apps/web/src/api.mjs";
import { createCodexAdapter } from "../packages/codex-adapter/index.mjs";

const safe = {auth:"chatgpt", provider:"mock", endpoint:"mock://local",
  overridesAbsent:true, noAdditionalCost:true, accountRevision:"a"};
const sample = {id:"1",roomId:"room",agentId:"agent",generation:1,threadId:"th",turnId:"t",text:"hello"};

for (const change of [
  {auth:"apiKey"}, {auth:"chatgptAuthTokens"}, {auth:"unknown"}, {provider:undefined},
  {endpoint:"https://example.invalid"}, {overridesAbsent:undefined},
  {noAdditionalCost:undefined,rateLimits:{remaining:100}}, {accountRevision:""},
]) {
  test("unsafe preflight blocks before and after review: "+Object.keys(change)[0]+" "+Object.values(change)[0],async()=>{
    let state=safe, starts=0, spawns=0;
    const adapter=createCodexAdapter({mode:"mock",spawnImpl(){spawns++;},
      mockOptions:{readState:()=>state,startMock(){starts++;}}});
    const {token}=adapter.review(sample);
    state={...safe,...change};
    assert.equal(adapter.probe().billingSafety,"unknown");
    assert.equal(adapter.consume(sample,token),null);
    assert.equal(adapter.review(sample).available,false);
    await setImmediate();
    assert.deepEqual([starts,spawns],[0,0]);
  });
}

test("approval binds job, payload, destination, generation, revision and deadline through dispatch",()=>{
  let now=0,state=safe,starts=0;
  const adapter=createCodexAdapter({mode:"mock",mockOptions:{
    now:()=>now,readState:()=>state,startMock(){starts++;},
  }});
  for(const key of Object.keys(sample)){
    const {token}=adapter.review(sample);
    assert.equal(adapter.consume({...sample,[key]:"changed"},token),null);
  }
  const offer=adapter.review(sample);
  now=offer.expiresAt;
  assert.equal(adapter.consume(sample,offer.token),null);
  const start=adapter.consume(sample,adapter.review(sample).token);
  state={...safe,accountRevision:"b"};
  assert.equal(start(()=>{}),false);
  state=safe;
  assert.equal(start(()=>{}),false);
  assert.equal(starts,0);
});

function setup(t, options={}, path=":memory:") {
  const calls=[];
  const store=openStore(path,{startMock(turn,finish){
    const run={turn,finish,interrupts:0};
    calls.push(run);
    return {interrupt(){run.interrupts++;return {accepted:true};},close(){}};
  },...options});
  t.after(()=>store.close());
  const room=store.createRoom({requestId:"r",name:"部屋"}).room.id;
  const send=(requestId="a",id=room)=>store.send(id,{requestId,text:"@writer",targets:[id+":codex"]}).messages[0].job;
  const approve=job=>store.act(room,job.id,"approve",{token:job.review.token});
  const history=()=>store.history(room,0,100).messages;
  return {calls,store,room,send,approve,history};
}
function terminal({turn},status="completed"){
  return {method:"turn/completed",threadId:turn.threadId,turnId:turn.turnId,status,text:"@reviewer"};
}

test("explicit target only, single use, isolated sessions, atomic persisted reply and no AI routing",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"yoriai-turn-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,"test.sqlite");
  const {store,room,calls,send,approve,history}=setup(t,{},path);
  store.send(room,{requestId:"plain",text:"@Codex",targets:[]});
  assert.equal(history()[0].job,undefined);
  const job=send(), other=store.createRoom({requestId:"b",name:"別室"}).room.id;
  assert.equal(job.status,"awaiting_owner");
  assert.equal(calls.length,0);
  assert.throws(()=>store.act(other,job.id,"approve",{token:job.review.token}),/job_not_found/);
  assert.throws(()=>store.act(room,job.id,"approve",{token:job.review.token,authConfirmed:true}),/invalid_input/);
  assert.throws(()=>send("busy"),/codex_busy/);
  approve(job);
  assert.throws(()=>approve(job),/job_changed/);
  const second=send("other",other);
  store.act(other,second.id,"approve",{token:second.review.token});
  assert.notEqual(calls[0].turn.threadId,calls[1].turn.threadId);
  calls[0].finish([terminal(calls[0])]);
  await setImmediate();
  assert.equal(send().status,"completed");
  assert.equal(calls.length,2);
  assert.equal(history().length,3);
  assert.equal(history()[2].replyTo,job.id);
  assert.deepEqual(history()[2].targets,[]);
  const pending=send("pending");
  const snapshot=history()[2];
  store.close();
  const reopened=setup(t,{},path);
  assert.deepEqual(reopened.history()[2],snapshot);
  assert.equal(reopened.history()[2].text,"@reviewer");
  assert.throws(()=>reopened.approve(pending),/approval_expired/);
  assert.equal(reopened.store.history(other,0,1).messages[0].job.status,"unknown");
  assert.equal(reopened.calls.length,0);
});

for (const [name,events,expected] of [
  ["disconnect",()=>undefined,"unknown"],
  ["wrong thread",e=>[{...e,threadId:"other"}],"unknown"],
  ["wrong turn",e=>[{...e,turnId:"other"}],"unknown"],
  ["duplicate terminal",e=>[e,e],"unknown"],
  ["failed",e=>[{...e,status:"failed"}],"failed"],
  ["interrupted",e=>[{...e,status:"interrupted"}],"cancelled"],
  ["completion wins race",e=>[e],"completed"],
]) {
  test("interrupt ACK remains pending until terminal: "+name,async t=>{
    const {store,room,calls,send,approve,history}=setup(t);
    const job=send();
    approve(job);
    store.act(room,job.id,"cancel",{});
    await setImmediate();
    assert.equal(calls[0].interrupts,1);
    assert.equal(history()[0].job.status,"stopping");
    calls[0].finish(events(terminal(calls[0])));
    await setImmediate();
    assert.equal(send().status,expected);
    assert.equal(history().length,expected==="completed"?2:1);
    assert.equal(calls.length,1);
    approve(send("new"));
    assert.notEqual(calls[0].turn.threadId,calls[1].turn.threadId);
    assert.equal(calls[1].turn.generation,2);
  });
}

test("missing terminal times out once and late success stays unknown",async t=>{
  const {send,approve,calls,history}=setup(t,{timeoutMs:5});
  approve(send());
  await setTimeout(25);
  calls[0].finish([terminal(calls[0])]);
  await setImmediate();
  assert.equal(send().status,"unknown");
  assert.equal(history().length,1);
  assert.equal(calls.length,1);
});

test("exec spike has no default process launcher even with legacy flags",async()=>{
  const adapter=createCodexAdapter({command:"/nonexistent/test-only",cwd:"/synthetic",
    executionApproved:true,authConfirmed:true,costConfirmed:true});
  assert.deepEqual(await adapter.probe(),{available:false});
  await assert.rejects(adapter.send({prompt:"test"}),{code:"AUTH_OR_COST_UNKNOWN"});
});

test("duplicate notifications cannot publish a successful reply",async t=>{
  const {send,approve,calls,history}=setup(t);
  approve(send());
  calls[0].finish([terminal(calls[0])]);
  calls[0].finish([terminal(calls[0])]);
  await setImmediate();
  assert.equal(history()[0].job.status,"unknown");
  assert.equal(history().length,1);
});

test("v1 upgrade preserves history and request ids",()=>{
  const dir=mkdtempSync(join(tmpdir(),"yoriai-v1-"));
  const path=join(dir,"test.sqlite");
  try {
    const old=openStore(path);
    const room=old.createRoom({requestId:"existing",name:"旧版"}).room.id;
    const input={requestId:"saved",text:"記録",targets:[room+":writer"]};
    const saved=old.send(room,input);
    old.close();
    // Recreate the v1 schema by removing the new tables and their index.
    const db=new DatabaseSync(path);
    db.exec("DROP TABLE room_mock_guests; DROP TABLE room_reviews; DROP TABLE room_labels; DROP TABLE codex_jobs; DROP TABLE hub_state; PRAGMA user_version=1");
    db.close();
    const upgraded=openStore(path);
    try {
      assert.deepEqual(upgraded.history(room,0,50).messages,saved.messages);
      assert.equal(upgraded.send(room,input).duplicate,true);
      const request=upgraded.send(room,{...input,requestId:"new",targets:[room+":codex"]});
      assert.equal(request.messages[0].job.status,"awaiting_owner");
    } finally { upgraded.close(); }
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test("expired review or account change needs fresh consent",t=>{
  let now=0, state=safe;
  const {send,store,room,approve,calls}=setup(t,{now:()=>now,readState:()=>state});
  const expired=send();
  now=expired.review.expiresAt;
  assert.throws(()=>approve(expired),/approval_expired/);
  const changed=send();
  state={...safe,accountRevision:"new"};
  assert.throws(()=>approve(changed),/approval_expired/);
  const fresh=send();
  assert.notEqual(fresh.review.token,changed.review.token);
  assert.equal(calls.length,0);
  assert.equal(approve(fresh).status,"running");
  assert.equal(calls.length,1);
});

test("second open on the same data fails without touching the live job; lock releases on close",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"yoriai-lock-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,"test.sqlite");
  const {store,calls,send,approve,history}=setup(t,{},path);
  const job=send();approve(job);
  assert.equal(history()[0].job.status,"running");
  // A duplicate start must be refused before any recovery write happens.
  assert.throws(()=>openStore(path),/hub_already_running/);
  assert.equal(history()[0].job.status,"running");
  calls[0].finish([terminal(calls[0])]);
  await setImmediate();
  assert.equal(history()[0].job.status,"completed");
  store.close();
  // The lock database stays behind but its transaction is released, so the
  // next start (including after a forced kill) is not blocked by residue.
  const reopened=openStore(path);
  reopened.close();
});

test("concurrent starters on the same data yield exactly one owner",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"yoriai-race-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,"test.sqlite");
  const storeUrl=new URL("../apps/hub/store.mjs",import.meta.url).href;
  // The owner holds the lock until the parent has heard from every starter
  // and writes the release file; a fixed hold time would let a slow-spawning
  // starter become a legitimate second owner after the first one exits.
  const release=join(dir,"release");
  const child=`
    import { openStore } from ${JSON.stringify(storeUrl)};
    import { existsSync } from "node:fs";
    try {
      const store=openStore(process.argv[1]);
      console.log("owner");
      const timer=setInterval(()=>{
        if (existsSync(process.argv[2])) { clearInterval(timer); store.close(); }
      }, 20);
      setTimeout(()=>{ clearInterval(timer); store.close(); }, 10000).unref();
    } catch (error) { console.log(error.message); }`;
  let heard=0;
  const results=await Promise.all(Array.from({length:8},()=>new Promise((resolve,reject)=>{
    const proc=spawn(process.execPath,["--input-type=module","-e",child,path,release],
      {stdio:["ignore","pipe","pipe"]});
    let out="",err="",counted=false;
    proc.stdout.on("data",d=>{ out+=d;
      if (!counted && out.includes("\n")) { counted=true;
        if (++heard===8) writeFileSync(release,"go"); } });
    proc.stderr.on("data",d=>err+=d);
    proc.on("error",reject);
    proc.on("close",()=>resolve(out.trim()||err.trim()));
  })));
  assert.equal(results.filter(r=>r==="owner").length,1,results.join(","));
  assert.equal(results.filter(r=>r==="hub_already_running").length,7,results.join(","));
  // After the owner exits, ownership is free again.
  openStore(path).close();
});

test("state version epoch survives restart so recovered unknown beats delayed running",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"yoriai-epoch-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,"test.sqlite");
  const first=setup(t,{},path);
  const job=first.send();first.approve(job);
  const running=first.history()[0];
  assert.equal(running.job.status,"running");
  assert.ok(Array.isArray(running.job.version));
  first.store.close();
  // Restart: recovery marks the job unknown under a strictly newer epoch,
  // independent of wall clock or how far the old sequence had advanced.
  const second=setup(t,{},path);
  const recovered=second.history()[0];
  assert.equal(recovered.job.status,"unknown");
  assert.ok(recovered.job.version[0]>running.job.version[0],
    JSON.stringify([running.job.version,recovered.job.version]));
  // A still-open page holding the pre-restart snapshot adopts unknown...
  assert.equal(mergeMessages([running],[recovered])[0].job.status,"unknown");
  // ...and a delayed pre-restart running response cannot revive it.
  assert.equal(mergeMessages([recovered],[running])[0].job.status,"unknown");
  second.store.close();
  // Each further start increments the epoch again.
  const third=setup(t,{},path);
  assert.ok(third.history()[0].job.version[0]>recovered.job.version[0]);
  third.store.close();
});
