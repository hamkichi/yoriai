import test from "node:test";
import assert from "node:assert/strict";
import {previewDraft,confirmDraft,validReply} from "../packages/manual-muse/bridge.mjs";

const room="synthetic-room",to=["test-only","muse.ai"].join("@");
const msg={id:"one",roomId:room,text:"日本語 📨 # @ % ? & : \n二行目\r三行目"};
test("confirmed draft contains exactly one body and a fixed subject",()=>{
  const p=previewDraft(room,[msg],to);
  assert.ok(!Object.hasOwn(p,"href"));
  const u=new URL(confirmDraft(p,room,[msg],to,true));
  assert.equal(u.protocol,"mailto:");assert.equal(u.pathname,to);
  assert.deepEqual([...u.searchParams.keys()],["subject","body"]);
  assert.equal(u.searchParams.get("subject"),p.subject);
  assert.equal(u.searchParams.get("body"),msg.text.replace(/\r\n|\n|\r/g,"\r\n"));
  assert.equal(u.hash,"");assert.ok(!u.href.includes(room));
});
test("invalid evidence never yields a draft",()=>{
  const review=previewDraft(room,[msg],to);
  for(const args of [[null,room,[msg],to,true],[review,room,[msg],to,false],[review,"other",[msg],to,true],
    [review,room,[msg,msg],to,true],[review,room,[],to,true],[review,room,[{...msg,text:"changed"}],to,true],
    [review,room,[{...msg,id:"other"}],to,true],[review,room,[msg],"other-"+to,true]]) {
    assert.throws(()=>confirmDraft(...args));
  }
});
test("reject unsupported address shapes, control characters and encoded fields",()=>{
  for(const v of ["",to+"\n",to+"\r\nX:1",to+"?bcc=x",to+"#x",to+","+to,to+";"+to,
    to+"%0a",to.replace("@","%40"),"["+to+"]",to+".invalid","."+to,"x.."+to," ".concat(to),
    "a".repeat(65)+"@muse.ai",to.replace("test","テスト")]) assert.throws(()=>previewDraft(room,[msg],v));
});
test("reject over-limit drafts without truncation, nulls and lone surrogates",()=>{
  for(const text of [""," \n","長".repeat(300),"a".repeat(2001),"a\0b","\ud800"]) assert.throws(()=>previewDraft(room,[{...msg,text}],to));
  let n=0;while(n<2000){try{previewDraft(room,[{...msg,text:"a".repeat(n+1)}],to);n++;}catch{break;}}
  const items=[{...msg,text:"a".repeat(n)}], p=previewDraft(room,items,to);
  assert.equal(confirmDraft(p,room,items,to,true).length,2000);
  assert.throws(()=>previewDraft(room,[{...msg,text:"a".repeat(n+1)}],to));
  assert.ok(validReply("a".repeat(2000)));assert.ok(!validReply("a".repeat(2001)));
});
