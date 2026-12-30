import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { syntheticAppServer } from "../packages/codex-adapter/app-server.mjs";
import { createMockTurns } from "../packages/codex-adapter/mock.mjs";

const fixture = fileURLToPath(new URL("./fixtures/app-server-peer.mjs",import.meta.url));
const example = {auth:"chatgpt",provider:"mock",endpoint:"mock://local",overridesAbsent:true,
  noAdditionalCost:true,accountRevision:"mock-1"};
const newJob = id => ({id,roomId:"demo",agentId:"codex-mock",generation:1,
  threadId:"slot-"+id,turnId:"turn-slot-"+id,text:"合成例"});
function harness(scenario = "ok", opts = {}) {
  const report={spawns:0,methods:[],deltas:[]};
  let stage = {...example}, clock = 1000;
  const adapter=createMockTurns({readState:()=>stage, now:()=>clock, timeoutMs:opts.timeoutMs??4000,
    startMock:syntheticAppServer({openPeer() {
      report.spawns++;
      const peer=spawn(process.execPath,["--permission","--allow-fs-read="+fixture,fixture,scenario],{
        cwd:fileURLToPath(new URL("./fixtures/",import.meta.url)), env:{},shell:false,
        stdio:["pipe","pipe","ignore"],windowsHide:true});
      const write=peer.stdin.write.bind(peer.stdin);
      peer.stdin.write=(line,...rest)=>{
        const m=JSON.parse(line);report.methods.push(m.method);
        if (m.method==="thread/start") opts.handshake?.({stage,stop:()=>adapter.interrupt("a"),advance:()=>{clock+=600001;}});
        if (m.method==="turn/interrupt") opts.interruptSent?.();
        return write(line,...rest);
      };
      return peer;
    }, onDelta(id,text) {report.deltas.push([id,text]);opts.delta?.(id);}})});
  return {adapter,report,stage,run(job) {
    const offer=adapter.review(job); const grant=adapter.consume(job,offer.token);
    assert.ok(grant);let resolve;
    const result=new Promise(r=>{resolve=r;});assert.equal(grant(resolve),true);
    assert.equal(grant(resolve),false);
    return result;
  }};
}
test("fresh synthetic pipes stream only scoped text and keep real route disabled",async()=>{
  const h=harness();
  assert.equal(h.adapter.probe().connected,false);
  for (const [id,roomId,agentId,generation] of [["a","A","alpha",1],["b","B","alpha",1],["c","A","beta",2]]) {
    assert.deepEqual(await h.run({...newJob(id),roomId,agentId,generation}),{status:"completed",text:"見本"});
  }
  assert.equal(h.report.spawns,3);
  assert.deepEqual(h.report.methods,Array(3).fill(["initialize","initialized","thread/start","turn/start"]).flat());
  assert.deepEqual(h.report.deltas,[["a","見本"],["b","見本"],["c","見本"]]);
});
test("unknown or live evidence cannot spawn; a consumed offer cannot be copied or replayed",()=>{
  for(const bad of [{auth:"unknown"},{endpoint:"unknown"},{provider:"openai"},{noAdditionalCost:null},
                     {accountRevision:""},{overridesAbsent:false}]) {
    const h=harness(), job=newJob("a");
    const offer=h.adapter.review(job);Object.assign(h.stage,bad);
    assert.equal(h.adapter.review(job).available,false);
    assert.equal(h.adapter.consume(job,offer.token),null);assert.equal(h.report.spawns,0);
  }
  for(const changed of [{id:"b"},{roomId:"b"},{agentId:"b"},{generation:2},{text:"違う"},
                        {threadId:"b"},{turnId:"b"}]) {
    const h=harness(),job=newJob("a"),token=h.adapter.review(job).token;
    assert.equal(h.adapter.consume({...job,...changed},token),null);assert.equal(h.report.spawns,0);
  }
  const h=harness(),job=newJob("a"),token=h.adapter.review(job).token;
  assert.ok(h.adapter.consume(job,token));assert.equal(h.adapter.consume(job,token),null);
});
for(const [label,handshake] of [
  ["stop before prompt",({stop})=>stop()],
  ["account revision",({stage})=>{stage.accountRevision="mock-2";}],
  ["billing evidence",({stage})=>{stage.noAdditionalCost=false;}],
  ["deadline",({advance})=>advance()],
]) test("recheck after handshake: "+label,async()=>{
  const h=harness("ok",{handshake});assert.deepEqual(await h.run(newJob("a")),{status:"unknown"});
  assert.equal(h.report.methods.includes("turn/start"),false);
});
for(const scenario of ["duplicate","wrong-turn","foreign","disconnect","server-request","bad-json","oversize"]) {
  test("abnormal stream is unknown without retry: "+scenario,async()=>{
    const h=harness(scenario); assert.deepEqual(await h.run(newJob("a")),{status:"unknown"});
    assert.equal(h.report.methods.filter(m=>m==="turn/start").length,1);assert.equal(h.report.spawns,1);
    if (scenario==="foreign") assert.deepEqual(h.report.deltas,[]);
  });
}
test("reused peer thread cannot receive a second prompt",async()=>{
  const h=harness("reuse");
  assert.equal((await h.run(newJob("a"))).status,"completed");
  assert.deepEqual(await h.run({...newJob("b"),roomId:"other",generation:2}),{status:"unknown"});
  assert.equal(h.report.methods.filter(m=>m==="turn/start").length,1);
});
for (const scenario of ["interrupt","ack-only"]) test(scenario+" is not a terminal ACK",async()=>{
  let signal;const sent=new Promise(r=>{signal=r;});
  const h=harness(scenario,{delta:id=>h.adapter.interrupt(id),interruptSent:signal,
    timeoutMs:scenario==="ack-only"?2000:4000});
  let done=false; const result=h.run(newJob("a")).then(r=>{done=true;return r;});
  await sent;assert.equal(done,false);
  assert.equal((await result).status,scenario==="interrupt"?"cancelled":"unknown");
  assert.equal(h.report.methods.filter(m=>m==="turn/interrupt").length,1);
});
