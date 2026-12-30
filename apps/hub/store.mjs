import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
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
function membersOf(roomId) {
  return [{id:"owner",name:"あなた",kind:"human",roomId,active:true},
    ...mocks.map(([role,name])=>({id:roomId+":"+role,name,role,kind:"agent",ownerId:"owner",roomId,active:true}))];
}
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
export function openStore(path, mockOptions) {
  const db = new DatabaseSync(path);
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
      if (id===appId && (version===1 || version===2)) {
        if (version===1) db.exec(jobsSchema);
      } else {
        if (id || version || db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get()) throw new Error("unsupported_database");
        db.exec(schema + jobsSchema);
        db.exec("PRAGMA application_id="+appId);
      }
      db.exec("UPDATE codex_jobs SET status='unknown' WHERE status IN ('running','stopping')");
    });
    db.exec("PRAGMA journal_mode=WAL");
  } catch(error) { db.close(); throw error; }

  const getRoom = db.prepare("SELECT id,name,createdAt FROM rooms WHERE id=?");
  function requireRoom(id) { return getRoom.get(id) ?? reject(404,"room_not_found"); }
  const range = db.prepare("SELECT * FROM messages WHERE roomId=? AND seq BETWEEN ? AND ? ORDER BY seq");
  const codex = codexJobs(db,tx,reject,mockOptions);
  function deserialize(row) {
    const message={...row,targets:JSON.parse(row.targets)};
    if (message.targets.includes(row.roomId+":codex")) message.job=codex.describe(row.roomId,row.id);
    return message;
  }
  return {
    close(){ codex.close(); if (db.isOpen) db.close(); },
    act:(...args)=>codex.act(...args),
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
    members(id) { requireRoom(id); return membersOf(id); },
    history(id,after,limit) {
      requireRoom(id);
      if(!Number.isSafeInteger(after)||after<0||!Number.isInteger(limit)||limit<1||limit>100) reject(400,"invalid_page");
      const rows=db.prepare("SELECT * FROM messages WHERE roomId=? AND seq>? ORDER BY seq LIMIT ?").all(id,after,limit+1);
      const messages=rows.slice(0,limit).map(deserialize);
      return {messages,after:messages.at(-1)?.seq??after,hasMore:rows.length>limit};
    },
    send(id,input) {
      requireRoom(id);
      validate(input,["requestId","text","targets"]);
      if(!string(input.text,2000)||!Array.isArray(input.targets)||input.targets.length>8) reject(400,"invalid_message");
      const members=membersOf(id), known=new Set(members.filter(m=>m.kind==="agent").map(m=>m.id));
      if(input.targets.some(target=>!known.has(target))) reject(400,"invalid_target");
      const targets=[...new Set(input.targets)].sort(), text=input.text.trim();
      const canonical=JSON.stringify([text,targets]);
      return tx(()=>{
        const prior=db.prepare("SELECT canonical,firstSeq,lastSeq FROM requests WHERE roomId=? AND requestId=?").get(id,input.requestId);
        if(prior) {
          if(prior.canonical!==canonical) reject(409,"request_id_conflict");
          return {messages:range.all(id,prior.firstSeq,prior.lastSeq).map(deserialize),duplicate:true};
        }
        const jobs=route({kind:"human_message",targets,senderId:"owner",requesterId:"owner",roomId:id,depth:0,remaining:8},members);
        if(jobs.length!==targets.length||jobs.some(j=>j.status!=="queued")) reject(403,"target_not_allowed");
        let seq=db.prepare("SELECT COALESCE(MAX(seq),0) AS n FROM messages WHERE roomId=?").get(id).n;
        if(seq+1+jobs.length+Number(codex.pending(id))>10_000) reject(429,"message_limit");
        const first=seq+1, human=randomUUID(), now=new Date().toISOString();
        const insert=db.prepare("INSERT INTO messages VALUES(?,?,?,?,?,?,?,?,?)");
        insert.run(id,++seq,human,"owner","human",text,JSON.stringify(targets),null,now);
        for(const {agentId} of jobs) {
          const agent=members.find(m=>m.id===agentId);
          if (agent.role==="codex") {
            codex.enqueue(id,human,agentId);
            continue;
          }
          insert.run(id,++seq,randomUUID(),agentId,"mock",agent.name+" が依頼を受け取りました。","[]",human,now);
        }
        db.prepare("INSERT INTO requests VALUES(?,?,?,?,?)").run(id,input.requestId,canonical,first,seq);
        return {messages:range.all(id,first,seq).map(deserialize),duplicate:false};
      });
    }
  };
}
