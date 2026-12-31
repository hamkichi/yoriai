// Test-only ACP v1 text profile. No process launcher, runtime path, network
// client, authentication or Hub integration. Only the test owns a Node peer.
const ok = condition => { if (!condition) throw new Error("fixture_protocol"); };
const object = x => x !== null && typeof x === "object" && !Array.isArray(x);
const exact = (x, keys) => object(x) && Object.keys(x).length === keys.length &&
  keys.every(k => Object.hasOwn(x, k));
const ident = x => typeof x === "string" && /^[a-zA-Z0-9_-]{1,96}$/.test(x);
const has = (x, k) => Object.hasOwn(x, k);
const texts = new Set(["合成テスト：青", "合成テスト：緑"]);
const MAX_JOBS = 1000, MAX_ACTIVE = 16;
const MAX_FRAME = 16384, MAX_BYTES = 65536, MAX_TEXT_BYTES = 4096;
const failed = () => ({status:"unknown"});
const request = (id,method,params) => ({jsonrpc:"2.0",id,method,params});

const GOOGLE = "google-acp-fixture", GROK = "grok-acp-fixture";

// Advertised IDs on the local test pipe are protocol data, not credentials.
// Accept only the documented cached-session method; never select an API key.
// The strict fixture profile rejects unknown, ambiguous or interactive records.
function offersCachedSession(methods) {
  if (!Array.isArray(methods) || methods.length < 1 || methods.length > 2) return false;
  const ids = new Set();
  for (const m of methods) {
    if (!exact(m, ["id","name"]) || typeof m.name !== "string" || !m.name.trim() ||
        m.name.length > 80 || !["cached_token","xai.api_key"].includes(m.id) || ids.has(m.id)) return false;
    ids.add(m.id);
  }
  return ids.has("cached_token");
}

function validJob(j, agent) {
  return exact(j, ["id","conversation","agent","generation","text"]) &&
    ident(j.id) && ident(j.conversation) && j.agent === agent &&
    Number.isSafeInteger(j.generation) && j.generation > 0 && texts.has(j.text);
}
function sameJob(a,b) {
  return validJob(b,a.agent) && ["id","conversation","agent","generation","text"].every(k=>a[k]===b[k]);
}

// A child-process-like local fixture is injected by tests. It receives no
// user-controlled command, arguments, cwd, endpoint, account or environment.
// Test state models a locally trusted fixture identity, NOT a provider probe.
export function createSyntheticAcp({openFixture, readState, fixtureAgent=GOOGLE, clock=Date.now, timeoutMs=2000,cancelTimeoutMs=timeoutMs}={}) {
  if (fixtureAgent!==GOOGLE && fixtureAgent!==GROK) throw new RangeError("unknown_fixture_agent");
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000 || !Number.isInteger(cancelTimeoutMs) || cancelTimeoutMs<1 || cancelTimeoutMs>30000)
    throw new RangeError("fixture_timeout");
  const offers = new Map(), used = new Set(), sessions = new Set(), active = new Map();
  let closed = false;
  function epoch() {
    if (closed || typeof openFixture !== "function" || typeof readState !== "function") return null;
    try {
      const s=readState();
      if (!exact(s,["mode","identity","endpoint","billing","tools","epoch"]) ||
          s.mode!=="synthetic" || s.identity!=="fixture" || s.endpoint!=="local-pipe" ||
          s.billing!=="no-provider" || s.tools!=="none" ||
          !Number.isSafeInteger(s.epoch) || s.epoch<1) return null;
      return s.epoch;
    } catch {return null;}
  }
  function review(job) {
    const e=epoch(), now=clock();
    if (e===null || !Number.isSafeInteger(now) || !validJob(job,fixtureAgent) || used.has(job.id)) return null;
    for (const [id,t] of offers) if (t.expiresAt<=now) offers.delete(id);
    if (offers.has(job.id) || offers.size+used.size>=MAX_JOBS) return null;
    const t=Object.freeze({job:Object.freeze({...job}),epoch:e,issuedAt:now,expiresAt:now+600000});
    offers.set(job.id,t);
    return t;
  }
  function start(job,t) {
    const now=clock(), e=epoch();
    if (e===null || !validJob(job,fixtureAgent) || !t || offers.get(job.id)!==t ||
        !sameJob(t.job,job) || t.epoch!==e || !Number.isSafeInteger(now) ||
        now<t.issuedAt || now>=t.expiresAt || used.has(job.id) || active.size>=MAX_ACTIVE)
      throw new Error("fixture_not_approved");
    offers.delete(job.id);
    used.add(job.id); // reserve synchronously, before opening any pipe
    let peer;
    try {peer=openFixture();} catch {return {result:Promise.resolve(failed()),cancel:()=>false};}
    const approved=()=>{
      const n=clock();return !closed && epoch()===t.epoch && Number.isSafeInteger(n) && n>=t.issuedAt && n<t.expiresAt;
    };
    const turn=exchange(peer,fixtureAgent,t.job.text,approved,sessions,timeoutMs,cancelTimeoutMs);
    active.set(t.job.id,turn);
    turn.result.then(()=>active.delete(t.job.id));
    return {result:turn.result,cancel:turn.cancel};
  }
  function close() {
    closed=true;offers.clear();
    for(const t of active.values())t.abort();
    active.clear();used.clear();sessions.clear();
  }
  return {review,start,close};
}

function exchange(peer,fixtureAgent,text,approved,sessions,timeoutMs,cancelTimeoutMs) {
  let phase="init", sid, tail=Buffer.alloc(0), bytes=0, textBytes=0, answer="";
  let cancelSent=false, denied=false, invalidRequest=false, terminal, done=false, resolve;
  const seenRequests=new Set(), decoder=new TextDecoder("utf-8",{fatal:true});
  const result=new Promise(r=>{resolve=r;});
  const timer=setTimeout(abort,timeoutMs);let cancelTimer;
  function abort() {
    if(done)return;
    done=true;clearTimeout(timer);clearTimeout(cancelTimer);
    peer.stdin.destroy();peer.stdout.destroy();peer.kill("SIGKILL");
    resolve(failed());
  }
  function write(msg) {
    peer.stdin.write(JSON.stringify(msg)+"\n");
  }
  function cancel() {
    if(done || terminal || cancelSent)return false;
    if(phase!=="prompt"){abort();return false;}
    cancelSent=true;cancelTimer=setTimeout(abort,cancelTimeoutMs);
    try {write({jsonrpc:"2.0",method:"session/cancel",params:{sessionId:sid}});}
    catch {abort();return false;}
    return true; // notification sent, not confirmation
  }
  function newSession() {
    phase="new";write(request(2,"session/new",{cwd:"/synthetic-room",mcpServers:[]}));
  }
  function incoming(m) {
    ok(!terminal && object(m) && m.jsonrpc==="2.0");
    if(has(m,"method")) {
      ok(phase==="prompt" && typeof m.method==="string" && object(m.params));
      if(has(m,"id")) {
        ok(exact(m,["jsonrpc","id","method","params"]) &&
          (ident(m.id) || Number.isSafeInteger(m.id)) && !seenRequests.has(m.id) && seenRequests.size<32);
        seenRequests.add(m.id);denied=true;answer="";
        if(m.method==="session/request_permission") {
          ok(m.params.sessionId===sid);
          write({jsonrpc:"2.0",id:m.id,result:{outcome:{outcome:"cancelled"}}});
        } else {
          // Reject filesystem, terminal and all other requests without doing work.
          invalidRequest=true;
          write({jsonrpc:"2.0",id:m.id,error:{code:-32601,message:"Unavailable"}});
        }
        return;
      }
      ok(exact(m,["jsonrpc","method","params"]) && m.method==="session/update" &&
        exact(m.params,["sessionId","update"]) && m.params.sessionId===sid && !denied);
      const u=m.params.update;
      ok(exact(u,["sessionUpdate","content"]) && u.sessionUpdate==="agent_message_chunk" &&
        exact(u.content,["type","text"]) && u.content.type==="text" && typeof u.content.text==="string");
      textBytes+=Buffer.byteLength(u.content.text);ok(textBytes<=MAX_TEXT_BYTES);
      answer+=u.content.text; return;
    }
    ok(exact(m,["jsonrpc","id","result"]) && object(m.result));
    if(phase==="init"){
      ok(m.id===1 && exact(m.result,["protocolVersion","agentCapabilities","authMethods"]) &&
        m.result.protocolVersion===1 && exact(m.result.agentCapabilities,[]) &&
        Array.isArray(m.result.authMethods) && approved());
      if(fixtureAgent===GROK){
        ok(offersCachedSession(m.result.authMethods));
        phase="auth";write(request(4,"authenticate",{methodId:"cached_token",_meta:{headless:true}}));return;
      }
      ok(m.result.authMethods.length===0);
      newSession();return;
    }
    if(phase==="auth"){
      ok(m.id===4 && exact(m.result,[]) && approved());
      newSession();return;
    }
    if(phase==="new"){
      ok(m.id===2 && exact(m.result,["sessionId"]) && ident(m.result.sessionId) &&
        !sessions.has(m.result.sessionId) && approved());
      sid=m.result.sessionId;sessions.add(sid);
      phase="prompt";write(request(3,"session/prompt",{sessionId:sid,prompt:[{type:"text",text}]}));return;
    }
    ok(phase==="prompt" && !invalidRequest && m.id===3 && exact(m.result,["stopReason"]));
    switch(m.result.stopReason) {
      case "end_turn":ok(!denied && answer.trim());terminal={status:"completed",text:answer};break;
      case "cancelled":ok(cancelSent);terminal={status:"cancelled"};break;
      case "refusal":terminal={status:"refused"};break;
      default:throw new Error("unsupported_stop");
    }
    phase="drain";peer.stdin.end();
  }
  peer.once("error",abort);peer.stdin.on("error",abort);peer.stdout.on("error",abort);
  peer.stdout.on("data",chunk=>{
    if(done)return;
    try{
      ok(Buffer.isBuffer(chunk));bytes+=chunk.length;ok(bytes<=MAX_BYTES);
      const all=Buffer.concat([tail,chunk]);let left=0, end;
      while((end=all.indexOf(10,left))!==-1) {
        ok(end>left && end-left<=MAX_FRAME);
        const line=decoder.decode(all.subarray(left,end)), value=JSON.parse(line);
        // Strict compact synthetic profile: ambiguous repeated keys are not accepted.
        ok(JSON.stringify(value)===line);incoming(value);left=end+1;
      }
      tail=all.subarray(left);ok(tail.length<=MAX_FRAME);
    }catch{abort();}
  });
  peer.once("close",(code,signal)=>{
    if(done)return;
    done=true;clearTimeout(timer);clearTimeout(cancelTimer);
    resolve(terminal && !tail.length && code===0 && !signal ? terminal : failed());
  });
  try{write(request(1,"initialize",{protocolVersion:1,clientCapabilities:{}}));}
  catch{abort();}
  return {result,cancel,abort};
}
