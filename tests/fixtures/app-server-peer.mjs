// Synthetic subprocess. Reads only stdin, writes only stdout; no provider code.
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
const scenario = process.argv[2] ?? "ok";
const threadId = scenario === "reuse" ? "duplicate-thread" : randomUUID(), turnId = randomUUID();
const note = (method,params) => send({method,params});
const send = m => process.stdout.write(JSON.stringify(m) + "\n");
const reply = (id,result) => send({id,result});
const turn = status => ({id:turnId,status,items:[],error:null});
const completed = (status,id=turnId) => note("turn/completed",{threadId,turn:{...turn(status),id}});
let phase = 0;
const rl = createInterface({input:process.stdin});
rl.on("line", line => {
  try {
    const {method,id,params:p} = JSON.parse(line);
    if (phase === 0 && method === "initialize" && p.clientInfo.name === "yoriai_fixture") {
      phase++; reply(id,{userAgent:"synthetic-peer",platformFamily:"synthetic",platformOs:"synthetic"});
    } else if (phase === 1 && method === "initialized" && id === undefined) {
      phase++;
    } else if (phase === 2 && method === "thread/start" && p.ephemeral === true &&
               p.approvalPolicy === "never" && p.sandbox === "read-only") {
      phase++; reply(id,{thread:{id:threadId}}); note("thread/started",{thread:{id:threadId}});
    } else if (phase === 3 && method === "turn/start" && p.threadId === threadId &&
               p.input.length === 1 && p.input[0].type === "text") {
      phase++; reply(id,{turn:turn("inProgress")});
      note("turn/started",{threadId,turn:turn("inProgress")});
      note("item/started",{threadId,turnId,item:{type:"agentMessage",id:"reply",text:""}});
      const delta = scenario === "foreign" ? "unrelated" : "見本";
      note("item/agentMessage/delta",{threadId:scenario === "foreign" ? "other" : threadId,turnId,itemId:"reply",delta});
      if (scenario === "disconnect") { process.exitCode=0; rl.close();process.stdin.destroy(); return; }
      if (scenario === "interrupt" || scenario === "ack-only") return;
      if (scenario === "bad-json") {process.stdout.write("{not-json}\n");return;}
      if (scenario === "oversize") {process.stdout.write("a".repeat(65537));return;}
      if (scenario === "server-request") { send({id:100,method:"fixture/unsupported",params:{}});return; }
      note("item/completed",{threadId,turnId,item:{type:"agentMessage",id:"reply",text:"見本"}});
      completed("completed",scenario === "wrong-turn" ? "other" : turnId);
      if (scenario === "ok") note("thread/status/changed",{threadId,status:{type:"idle"}});
      if (scenario === "duplicate") setImmediate(()=>completed("failed"));
    } else if (phase === 4 && method === "turn/interrupt" && p.threadId === threadId && p.turnId === turnId) {
      phase++;reply(id,{});
      if (scenario === "interrupt") setTimeout(()=>completed("interrupted"),30);
      // ACK only never confirms cancellation; timeout is left to the caller.
    } else { process.exitCode = 2; rl.close();process.stdin.destroy(); }
  } catch { process.exitCode = 3;rl.close();process.stdin.destroy(); }
});
