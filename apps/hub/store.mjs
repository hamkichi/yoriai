import { reviewSchema, roomReviews } from "./reviews.mjs";
import { validReply } from "../../packages/manual-muse/bridge.mjs";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { closeSync, lstatSync, openSync } from "node:fs";
import { codexJobs, jobsSchema } from "./codex.mjs";
import { route } from "../../packages/router/index.mjs";

export class HubError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}
const reject = (status, code) => { throw new HubError(status, code); };
const string = (v, max) => typeof v === "string" && v.trim().length > 0 && v.length <= max && !v.includes("\0");
function validate(object, keys) {
  if (!object || Array.isArray(object) || typeof object !== "object" ||
      Object.keys(object).length !== keys.length || !keys.every(k => Object.hasOwn(object, k))) reject(400,"invalid_input");
  if (typeof object.requestId !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(object.requestId)) reject(400,"invalid_request_id");
}
const mocks = [["writer","設計係 (Mock)"],["reviewer","レビュー係 (Mock)"],["codex","Codex (Mock)"]];
function baseMembers(roomId) {
  return [{id:"owner",name:"あなた",kind:"human",roomId,active:true},
    ...mocks.map(([role,name])=>({id:roomId+":"+role,name,role,kind:"agent",ownerId:"owner",roomId,active:true}))];
}
// Local demonstration identities only; never pass through to a provider adapter.
const catalog = [
  ["gemini","Gemini (Mock)"],["grok","Grok (Mock)"],["claude","Claude (Mock)"],["muse","個人Muse (Mock)"]
];
const guestSchema = `
  CREATE TABLE room_mock_guests(roomId TEXT NOT NULL REFERENCES rooms(id),
    provider TEXT NOT NULL CHECK(provider IN ('gemini','grok','claude','muse')),
    PRIMARY KEY(roomId,provider)) STRICT;
  PRAGMA user_version=4;
`;
const guestId = (room,key) => room+":demo-"+key;
const appId = 0x59524931; // YRI1
const schema = `
  CREATE TABLE rooms(id TEXT PRIMARY KEY, name TEXT NOT NULL, createdAt TEXT NOT NULL, requestId TEXT NOT NULL UNIQUE) STRICT;
  CREATE TABLE messages(roomId TEXT NOT NULL REFERENCES rooms(id), seq INTEGER NOT NULL,
    id TEXT NOT NULL UNIQUE, senderId TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('human','mock')),
    text TEXT NOT NULL, targets TEXT NOT NULL, replyTo TEXT, createdAt TEXT NOT NULL,
    PRIMARY KEY(roomId,seq)) STRICT;
  CREATE TABLE requests(roomId TEXT NOT NULL REFERENCES rooms(id), requestId TEXT NOT NULL,
    canonical TEXT NOT NULL, firstSeq INTEGER NOT NULL, lastSeq INTEGER NOT NULL,
    PRIMARY KEY(roomId,requestId)) STRICT;
`;
// Single ownership of the data file, taken before the database is opened:
// startup recovery (running/stopping -> unknown) and schema migration must
// never run while another Hub process is alive on the same data, or a failed
// second start would destroy the first process's live jobs. Ownership is a
// write transaction held open on a dedicated lock database for the Hub's
// whole lifetime: SQLite/OS file locking releases it when the process exits
// (including a forced kill), so there is no stale-lock reclaim race. The lock
// database itself is never deleted. Local filesystem only.
function acquireOwnership(path) {
  if (path === ":memory:") return () => {};
  const lock = path + ".lock.sqlite";
  // Pre-create with owner-only permissions; an existing entry is inspected
  // below and never followed blindly.
  try { closeSync(openSync(lock, "wx", 0o600)); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
  const stat = lstatSync(lock);
  if (!stat.isFile() || (process.platform !== "win32" &&
      ((stat.mode & 0o077) !== 0 || stat.uid !== process.getuid())))
    throw new Error("hub_already_running");
  const db = new DatabaseSync(lock);
  try {
    db.exec("PRAGMA busy_timeout=0; PRAGMA journal_mode=DELETE");
    db.exec("CREATE TABLE IF NOT EXISTS owner(pid INTEGER) STRICT");
    db.exec("BEGIN IMMEDIATE");
  } catch (error) {
    try { db.close(); } catch {}
    if (/busy|locked/i.test(error.message)) throw new Error("hub_already_running");
    throw error;
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    try { db.exec("ROLLBACK"); } catch {}
    try { db.close(); } catch {}
  };
}
export function openStore(path, mockOptions) {
  const release = acquireOwnership(path);
  let db;
  try {
    db = new DatabaseSync(path);
  } catch (error) { release(); throw error; }
  function tx(fn) {
    db.exec("BEGIN IMMEDIATE");
    try { const result=fn(); db.exec("COMMIT"); return result; }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  try {
    db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=1500");
    tx(()=>{
      const { application_id:id }=db.prepare("PRAGMA application_id").get();
      const { user_version:version }=db.prepare("PRAGMA user_version").get();
      if (id===appId && (version>=1 && version<=4)) {
        if (version===1) db.exec(jobsSchema);
        if (version<3) db.exec(reviewSchema);
        if (version<4) db.exec(guestSchema);
      } else {
        if (id || version || db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get()) throw new Error("unsupported_database");
        db.exec(schema + jobsSchema + reviewSchema + guestSchema);
        db.exec("PRAGMA application_id="+appId);
      }
      db.exec("UPDATE codex_jobs SET status='unknown' WHERE status IN ('running','stopping')");
    });
    db.exec("PRAGMA journal_mode=WAL");
  } catch(error) { db.close(); release(); throw error; }

  const getRoom = db.prepare("SELECT id,name,createdAt FROM rooms WHERE id=?");
  function requireRoom(id) { return getRoom.get(id) ?? reject(404,"room_not_found"); }
  const getGuests=db.prepare("SELECT provider FROM room_mock_guests WHERE roomId=?");
  const joinGuest=db.prepare("INSERT INTO room_mock_guests(roomId,provider) VALUES(?,?) ON CONFLICT(roomId,provider) DO NOTHING");
  function roster(roomId) {
    requireRoom(roomId);
    const joined=new Set(getGuests.all(roomId).map(row=>row.provider));
    const candidates=catalog.map(([key,name])=>({id:guestId(roomId,key),name,joined:joined.has(key)}));
    const members=[...baseMembers(roomId),...candidates.filter(c=>c.joined).map(c=>({
      id:c.id,name:c.name,kind:"agent",role:"guest-mock",ownerId:"owner",roomId,active:true
    }))];
    return {members,candidates};
  }
  const membersOf = id => roster(id).members;
  const range = db.prepare("SELECT * FROM messages WHERE roomId=? AND seq BETWEEN ? AND ? ORDER BY seq");
  const codex = codexJobs(db,tx,reject,mockOptions);
  // Shared local Mock reply sink. No transport invocation, routing, or author claims from text.
  const mockReplyInsert=db.prepare("INSERT INTO messages VALUES(?,?,?,?,'mock',?,'[]',?,?)");
  function writeMockReply(room,seq,agentId,text,replyTo,now) {
    const id=randomUUID();mockReplyInsert.run(room,seq,id,agentId,text,replyTo,now);return id;
  }
  function deserialize(row) {
    const message={...row,targets:JSON.parse(row.targets)};
    if (row.senderId==="owner:manual-muse") message.provenance="manual-muse";
    if (message.targets.includes(row.roomId+":codex")) message.job=codex.describe(row.roomId,row.id);
    return message;
  }
  return {
    close(){ codex.close(); if (db.isOpen) db.close(); release(); },
    act:(...args)=>codex.act(...args),
    reviews:roomReviews(db,tx,{membersOf,requireRoom,reject,pendingCodex:codex.pending,writeMockReply}),
    rooms:()=>db.prepare("SELECT id,name,createdAt FROM rooms ORDER BY rowid").all(),
    createRoom(input) {
      validate(input,["requestId","name"]);
      if (!string(input.name,80)) reject(400,"invalid_room_name");
      const name=input.name.trim();
      return tx(()=>{
        const prev=db.prepare("SELECT id,name,createdAt FROM rooms WHERE requestId=?").get(input.requestId);
        if (prev) {
          if (prev.name!==name) reject(409,"request_id_conflict");
          return {room:prev,duplicate:true};
        }
        if (db.prepare("SELECT COUNT(*) AS n FROM rooms").get().n>=64) reject(429,"room_limit");
        const room={id:randomUUID(),name,createdAt:new Date().toISOString()};
        db.prepare("INSERT INTO rooms VALUES(?,?,?,?)").run(room.id,name,room.createdAt,input.requestId);
        return {room,duplicate:false};
      });
    },
    members(id) { requireRoom(id); return baseMembers(id); }, // Original client contract.
    roster,
    joinMock(id,input) {
      requireRoom(id);
      if(!input || Array.isArray(input) || Object.keys(input).length!==1 ||
         !Object.hasOwn(input,"candidateId")) reject(400,"invalid_candidate");
      const selected=catalog.find(([key])=>guestId(id,key)===input.candidateId);
      if(!selected)reject(400,"invalid_candidate");
      return tx(()=>{
        const duplicate=joinGuest.run(id,selected[0]).changes===0;
        return {...roster(id),duplicate};
      });
    },
    historyWindow(id,before=null,limit=50) {
      requireRoom(id);
      if(!Number.isInteger(limit)||limit<1||limit>100)reject(400,"invalid_page");
      // A write quota is not an upper bound for a read of an existing database.
      let rows;
      if(before===null){
        rows=db.prepare("SELECT * FROM messages WHERE roomId=? ORDER BY seq DESC LIMIT ?").all(id,limit+1);
      }else{
        const at=db.prepare("SELECT seq FROM messages WHERE roomId=? AND id=?").get(id,before)?.seq;
        if(at===undefined)reject(404,"cursor_not_found");
        rows=db.prepare("SELECT * FROM messages WHERE roomId=? AND seq<? ORDER BY seq DESC LIMIT ?").all(id,at,limit+1);
      }
      const messages=rows.slice(0,limit).reverse().map(deserialize);
      return {messages,nextBefore:rows.length>limit?messages[0].id:null};
    },
    history(id,after,limit) {
      requireRoom(id);
      if(!Number.isSafeInteger(after)||after<0||!Number.isInteger(limit)||limit<1||limit>100) reject(400,"invalid_page");
      const rows=db.prepare("SELECT * FROM messages WHERE roomId=? AND seq>? ORDER BY seq LIMIT ?").all(id,after,limit+1);
      const messages=rows.slice(0,limit).map(deserialize);
      return {messages,after:messages.at(-1)?.seq??after,hasMore:rows.length>limit};
    },
    send(id,input) { return append(id,input,false); },
    importReply(id,input) { return append(id,input,true); }
  };
  function append(id,input,manual) {
      requireRoom(id);
      validate(input,manual?["requestId","text"]:["requestId","text","targets"]);
      if(manual && !validReply(input.text)) reject(400,"invalid_message");
      if(manual) input={...input,targets:[]};
      if(!string(input.text,2000)||!Array.isArray(input.targets)||input.targets.length>8) reject(400,"invalid_message");
      const members=membersOf(id), known=new Set(members.filter(m=>m.kind==="agent").map(m=>m.id));
      if(input.targets.some(target=>!known.has(target))) reject(400,"invalid_target");
      const targets=[...new Set(input.targets)].sort(), text=manual?input.text:input.text.trim();
      const canonical=JSON.stringify(manual?["manual-muse",text]:[text,targets]);
      return tx(()=>{
        const prior=db.prepare("SELECT canonical,firstSeq,lastSeq FROM requests WHERE roomId=? AND requestId=?").get(id,input.requestId);
        if(prior) {
          if(prior.canonical!==canonical) reject(409,"request_id_conflict");
          return {messages:range.all(id,prior.firstSeq,prior.lastSeq).map(deserialize),duplicate:true};
        }
        const jobs=manual?[]:route({kind:"human_message",targets,senderId:"owner",requesterId:"owner",roomId:id,depth:0,remaining:8},members);
        if(jobs.length!==targets.length||jobs.some(j=>j.status!=="queued")) reject(403,"target_not_allowed");
        let seq=db.prepare("SELECT COALESCE(MAX(seq),0) AS n FROM messages WHERE roomId=?").get(id).n;
        if(seq+1+jobs.length+Number(codex.pending(id))>10_000) reject(429,"message_limit");
        const first=seq+1, human=randomUUID(), now=new Date().toISOString();
        const insert=db.prepare("INSERT INTO messages VALUES(?,?,?,?,?,?,?,?,?)");
        insert.run(id,++seq,human,manual?"owner:manual-muse":"owner","human",text,JSON.stringify(targets),null,now);
        for(const {agentId} of jobs) {
          const agent=members.find(m=>m.id===agentId);
          if (agent.role==="codex") {
            codex.enqueue(id,human,agentId);
            continue;
          }
          writeMockReply(id,++seq,agentId,agent.name+" が依頼を受け取りました。",human,now);
        }
        db.prepare("INSERT INTO requests VALUES(?,?,?,?,?)").run(id,input.requestId,canonical,first,seq);
        return {messages:range.all(id,first,seq).map(deserialize),duplicate:false};
      });
  }
}
