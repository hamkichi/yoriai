import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createSyntheticAcp } from "../packages/acp-fixture/transport.mjs";

const script=fileURLToPath(new URL("./fixtures/acp-peer.mjs",import.meta.url));
const job=(id="a",extra={})=>({id,conversation:"room-a",agent:"google-acp-fixture",generation:1,text:"合成テスト：青",...extra});
const trusted=()=>({mode:"synthetic",identity:"fixture",endpoint:"local-pipe",billing:"no-provider",tools:"none",epoch:1});

function harness(scenario="ok",{timeoutMs=2500,cancelTimeoutMs=timeoutMs,onWrite}={}) {
  const writes=[], closes=[];let opens=0, state=trusted(), now=1000, notify;
  const firstChunk=new Promise(r=>{notify=r;});
  function openFixture(){
    opens++;
    const child=spawn(process.execPath,["--permission","--allow-fs-read="+script,script,scenario],
      {env:{},stdio:["pipe","pipe","ignore"],shell:false});
    closes.push(new Promise(r=>child.once("close",(code,signal)=>r({code,signal}))));
    const real=child.stdin.write.bind(child.stdin);
    child.stdin.write=(line,...args)=>{const m=JSON.parse(line);writes.push(m);onWrite?.(m,state);return real(line,...args);};
    child.stdout.on("data",b=>{if(b.includes("agent_message_chunk"))notify();});
    return child;
  }
  const acp=createSyntheticAcp({openFixture,readState:()=>state,clock:()=>now,timeoutMs,cancelTimeoutMs});
  return {acp,writes,closes,firstChunk,opens:()=>opens,state,clock:n=>{now=n;},
    run(j=job()){const t=acp.review(j);assert.ok(t);return acp.start(j,t);}};
}

test("synthetic one-shot ACP: exact init/new/prompt, aggregates only text",async()=>{
  const h=harness(), j=job(), turn=h.run(j);
  assert.deepEqual(await turn.result,{status:"completed",text:"合成テスト：青／完了"});
  assert.deepEqual(h.writes.map(x=>x.method),["initialize","session/new","session/prompt"]);
  assert.deepEqual(h.writes[2].params.prompt,[{type:"text",text:j.text}]);
  assert.deepEqual(h.writes[1].params,{cwd:"/synthetic-room",mcpServers:[]});
  assert.equal(h.opens(),1);assert.equal(h.acp.review(j),null);assert.equal(turn.cancel(),false);
});

test("defaults, unknown evidence, changed scope and expired tickets never open a pipe",()=>{
  assert.equal(createSyntheticAcp().review(job()),null);
  const h=harness(), j=job(), t=h.acp.review(j);
  for(const bad of [job("b"),job("a",{conversation:"room-b"}),job("a",{generation:2}),
    job("a",{agent:"real"}),job("a",{text:"合成テスト：緑"}),{...j,command:"agy"}])
    assert.throws(()=>h.acp.start(bad,t),/fixture_not_approved/);
  assert.throws(()=>h.acp.start(j,{...t}),/fixture_not_approved/);
  h.clock(t.expiresAt);assert.throws(()=>h.acp.start(j,t),/fixture_not_approved/);
  h.state.billing="unknown";assert.equal(h.acp.review(job("b")),null);
  assert.equal(h.opens(),0);assert.deepEqual(h.writes,[]);
});

test("authorization changes during handshake: no prompt and no regrant",async()=>{
  const h=harness("ok",{onWrite:(m,s)=>{if(m.method==="session/new")s.epoch++;}});
  const j=job(), t=h.acp.review(j), turn=h.acp.start(j,t);
  assert.throws(()=>h.acp.start(j,t));assert.equal(h.acp.review(j),null);
  assert.deepEqual(await turn.result,{status:"unknown"});
  assert.equal(h.writes.filter(x=>x.method==="session/prompt").length,0);
  assert.equal(h.acp.review(j),null);
});

test("separate room/generation jobs get separate newly allocated sessions",async()=>{
  const h=harness(), a=h.run(), b=h.run(job("b",{conversation:"room-b",generation:2,text:"合成テスト：緑"}));
  const results=await Promise.all([a.result,b.result]);
  assert.deepEqual(results.map(x=>x.text),["合成テスト：青／完了","合成テスト：緑／完了"]);
  const prompts=h.writes.filter(x=>x.method==="session/prompt");
  assert.notEqual(prompts[0].params.sessionId,prompts[1].params.sessionId);
  assert.equal(h.opens(),2);
});

test("a session ID previously used by another peer is never prompted again",async()=>{
  const h=harness("repeat-session");assert.equal((await h.run().result).status,"completed");
  assert.deepEqual(await h.run(job("b",{generation:2})).result,{status:"unknown"});
  assert.equal(h.writes.filter(x=>x.method==="session/prompt").length,1);
});

test("permission request receives the ACP cancelled outcome; no option is granted",async()=>{
  const h=harness("permission");
  assert.deepEqual(await h.run().result,{status:"refused"});
  assert.deepEqual(h.writes.at(-1),{jsonrpc:"2.0",id:"permission-1",result:{outcome:{outcome:"cancelled"}}});
  assert.equal((await h.closes[0]).code,0);
});

test("filesystem request receives an RPC denial, never file contents",async()=>{
  const h=harness("filesystem");assert.deepEqual(await h.run().result,{status:"unknown"});
  assert.deepEqual(h.writes.at(-1),{jsonrpc:"2.0",id:"fs-1",error:{code:-32601,message:"Unavailable"}});
});

for(const [scenario,state] of [["hold","cancelled"],["race","completed"],["late-cancel","unknown"]]) {
  test("cancel notification is not a terminal result: "+scenario,async()=>{
    const h=harness(scenario,{cancelTimeoutMs:scenario==="late-cancel"?60:2500});
    const t=h.run();
    assert.equal(await Promise.race([h.firstChunk.then(()=>true),t.result.then(()=>false)]),true);
    assert.equal(t.cancel(),true);assert.equal(t.cancel(),false);
    const answer=await t.result;assert.equal(answer.status,state);
    if(state==="completed")assert.equal(answer.text,"合成テスト：青／停止前");
    else assert.equal(answer.text,undefined);
    assert.equal(h.writes.filter(x=>x.method==="session/cancel").length,1);
    assert.equal(h.writes.filter(x=>x.method==="session/prompt").length,1);
    assert.equal(h.acp.review(job()),null);
  });
}
for(const scenario of ["bad-version","disconnect","malformed","invalid-utf8","too-large",
  "too-much-text","other-session","unknown-notification","unknown-stop","unasked-cancel",
  "no-text","wrong-id","duplicate-end","post-terminal","partial-tail","nonzero-exit","timeout"]){
  test("fail closed without retries: "+scenario,async()=>{
    const h=harness(scenario,{timeoutMs:scenario==="timeout"?220:2500});
    const t=h.run();assert.deepEqual(await t.result,{status:"unknown"});
    assert.equal(h.opens(),1);assert.equal(h.acp.review(job()),null);
    assert.equal(h.writes.filter(x=>x.method==="session/prompt").length<=1,true);
    await h.closes[0];
  });
}
test("close during initialization invalidates every offer and sends no prompt",async()=>{
  const h=harness(), other=job("other"), offered=h.acp.review(other), t=h.run();
  h.acp.close();assert.deepEqual(await t.result,{status:"unknown"});
  assert.throws(()=>h.acp.start(other,offered));assert.equal(h.acp.review(job()),null);
  assert.equal(h.writes.some(x=>x.method==="session/prompt"),false);
});

test("UTF-8 text split across writes is decoded after the whole frame",async()=>{
  assert.deepEqual(await harness("split-utf8").run().result,{status:"completed",text:"藍"});
});
