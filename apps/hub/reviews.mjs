import { randomUUID } from "node:crypto";
import { route } from "../../packages/router/index.mjs";

// Room-local display metadata. Never substitute these labels for member.role or authorization.
const labels = ["PM","実装","レビュー","観察"];
const defaultLabel = p => p.kind==="human" ? "PM" : p.role==="writer" ? "実装" : p.role==="reviewer" ? "レビュー" : "観察";
export const reviewSchema = `
  CREATE TABLE room_labels(roomId TEXT NOT NULL REFERENCES rooms(id), memberId TEXT NOT NULL,
    label TEXT NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY(roomId,memberId)) STRICT;
  CREATE TABLE room_reviews(roomId TEXT NOT NULL REFERENCES rooms(id), id TEXT PRIMARY KEY,
    requestId TEXT NOT NULL, sourceId TEXT NOT NULL REFERENCES messages(id), targetId TEXT NOT NULL,
    type TEXT NOT NULL CHECK(type='review'), status TEXT NOT NULL CHECK(status IN ('pending','completed','cancelled')),
    responseId TEXT REFERENCES messages(id), UNIQUE(roomId,requestId)) STRICT;
  PRAGMA user_version=3;
`;
const uuid = id => typeof id==="string" && /^[a-f0-9-]{36}$/.test(id);
function keys(input, fields) {
  return input && typeof input==="object" && !Array.isArray(input) &&
    Object.keys(input).length===fields.length && fields.every(k=>Object.hasOwn(input,k));
}
export function roomReviews(db,tx,{membersOf,requireRoom,reject,pendingCodex,writeMockReply}) {
  const source=db.prepare("SELECT seq,text FROM messages WHERE roomId=? AND id=?");
  const byId=db.prepare("SELECT * FROM room_reviews WHERE roomId=? AND id=?");
  const prior=db.prepare("SELECT * FROM room_reviews WHERE roomId=? AND requestId=?");
  const label=db.prepare("SELECT label,revision FROM room_labels WHERE roomId=? AND memberId=?");
  function people(room) {
    return membersOf(room).map(p=>({...p,...(label.get(room,p.id)??{label:defaultLabel(p),revision:0})}));
  }
  function eligible(room,id) {
    return membersOf(room).find(p=>p.active && p.id===id && ["writer","reviewer"].includes(p.role));
  }
  const view="SELECT r.id,r.sourceId,m.seq AS sourceSeq,r.targetId,r.type,r.status,r.responseId FROM room_reviews r JOIN messages m ON m.id=r.sourceId AND m.roomId=r.roomId WHERE r.roomId=?";
  const latest=db.prepare(view+" ORDER BY r.rowid DESC LIMIT ?");
  const older=db.prepare(view+" AND r.rowid<? ORDER BY r.rowid DESC LIMIT ?");
  const cursor=db.prepare("SELECT rowid AS pos FROM room_reviews WHERE roomId=? AND id=?");
  const single=db.prepare(view+" AND r.id=?");
  function get(room,before=null,limit=20) {
    requireRoom(room);
    if(!Number.isInteger(limit)||limit<1||limit>50)reject(400,"invalid_page");
    const pos=before===null?null:cursor.get(room,before)?.pos;
    if(pos===undefined)reject(404,"cursor_not_found");
    const rows=pos===null?latest.all(room,limit+1):older.all(room,pos,limit+1);
    const reviews=rows.slice(0,limit);
    return {people:people(room),reviews,nextBefore:rows.length>limit?reviews.at(-1).id:null};
  }
  function updated(room,id) {return {...get(room),changedReview:single.get(room,id)};}
  function setLabel(room,input) {
    requireRoom(room);
    if(!keys(input,["memberId","label","revision"]) || !labels.includes(input.label) ||
        !Number.isSafeInteger(input.revision) || input.revision<0) reject(400,"invalid_label");
    return tx(()=>{
      const p=people(room).find(p=>p.id===input.memberId);
      if(!p)reject(400,"invalid_member");
      if(!p.active)reject(409,"mock_left");
      if(p.revision!==input.revision && !(p.revision===input.revision+1 && p.label===input.label))reject(409,"label_changed");
      if(p.label!==input.label) db.prepare("INSERT INTO room_labels VALUES(?,?,?,?) ON CONFLICT(roomId,memberId) DO UPDATE SET label=excluded.label,revision=excluded.revision")
        .run(room,p.id,input.label,p.revision+1);
      return get(room);
    });
  }
  function create(room,input) {
    requireRoom(room);
    if(!keys(input,["requestId","sourceId","targetId","type"]) || typeof input.requestId!=="string" ||
      !/^[a-zA-Z0-9_-]{1,80}$/.test(input.requestId) || input.type!=="review" || !uuid(input.sourceId) ||
      !eligible(room,input.targetId))reject(400,"invalid_review");
    return tx(()=>{
      const before=prior.get(room,input.requestId);
      if(before){
        if(before.sourceId!==input.sourceId || before.targetId!==input.targetId)reject(409,"request_id_conflict");
        return {id:before.id,duplicate:true,board:updated(room,before.id)};
      }
      if(!source.get(room,input.sourceId))reject(404,"source_not_found");
      const routed=route({kind:"human_message",targets:[input.targetId],senderId:"owner",requesterId:"owner",roomId:room,depth:0,remaining:1},membersOf(room));
      if(routed.length!==1 || routed[0].status!=="queued" || routed[0].agentId!==input.targetId)reject(403,"target_not_allowed");
      if(db.prepare("SELECT COUNT(*) AS n FROM room_reviews WHERE roomId=?").get(room).n>=500)reject(429,"review_limit");
      const id=randomUUID();
      db.prepare("INSERT INTO room_reviews VALUES(?,?,?,?,?,'review','pending',NULL)").run(room,id,input.requestId,input.sourceId,input.targetId);
      return {id,duplicate:false,board:updated(room,id)};
    });
  }
  function act(room,id,action,input) {
    requireRoom(room);
    if(!uuid(id)||!keys(input,[])||!["complete","cancel"].includes(action))reject(400,"invalid_review_action");
    return tx(()=>{
      const row=byId.get(room,id);
      if(!row)reject(404,"review_not_found");
      const next=action==="complete"?"completed":"cancelled";
      if(row.status===next)return updated(room,id);
      if(row.status!=="pending")reject(409,"review_terminal");
      let responseId=null;
      if(action==="complete") {
        const m=source.get(room,row.sourceId), target=eligible(room,row.targetId);
        if(!m||!target)reject(409,"review_changed");
        const seq=db.prepare("SELECT COALESCE(MAX(seq),0)+1 AS n FROM messages WHERE roomId=?").get(room).n;
        if(seq+Number(pendingCodex(room))>10000)reject(429,"message_limit");
        // Same room-local fixed Mock reply mechanism as a direct mention; no Codex path,
        // external model, re-routing or inferred recipient. Only the selected source is referenced.
        const text=target.name+"：発言 #"+m.seq+" のレビュー見本です。"+(m.text.includes("？")||m.text.includes("?")?"質問に答えるための条件は明確ですか？":"要点と完了条件を一つずつ確認してください。");
        responseId=writeMockReply(room,seq,target.id,text,row.sourceId,new Date().toISOString());
      }
      db.prepare("UPDATE room_reviews SET status=?,responseId=? WHERE roomId=? AND id=? AND status='pending'").run(next,responseId,room,id);
      return updated(room,id);
    });
  }
  return {get,setLabel,create,act};
}
