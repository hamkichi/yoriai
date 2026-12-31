import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { createHubServer } from "../apps/hub/http.mjs";
import { openStore } from "../apps/hub/store.mjs";
import { webFiles } from "../apps/hub/web.mjs";
import { prepareDirectory } from "../apps/hub/data-dir.mjs";
import { mergeMessages,mergeReviewMutation,newerRoster } from "../apps/web/src/api.mjs";

function temporary(fn) {
  const path=mkdtempSync(join(tmpdir(),"yoriai-web-test-"));
  try{return fn(path);}finally{rmSync(path,{recursive:true,force:true});}
}
test("only known production assets are served",()=>temporary(root=>{
  const assets=join(root,"assets");mkdirSync(assets);
  for(const name of ["index.html","icon.svg","manifest.webmanifest","sw.js","private","assets/ok-1.css","assets/readme.txt","assets/a.map"])writeFileSync(join(root,name),"ok");
  const files=webFiles(root);
  assert.deepEqual([...files.keys()].sort(),["/","/assets/ok-1.css","/icon.svg","/manifest.webmanifest","/sw.js"]);
}));
test("message reconciliation de-duplicates an idempotent retry and orders by sequence",()=>{
  const a={id:"a",seq:1},b={id:"b",seq:2};
  assert.deepEqual(mergeMessages([b],[a,b]),[a,b]);
});
test("stale history responses never move a job backwards",()=>{
  const at=status=>({id:"m",seq:1,job:{id:"j",status}});
  // Delayed awaiting snapshot arriving after approval must keep running.
  assert.equal(mergeMessages([at("running")],[at("awaiting_owner")])[0].job.status,"running");
  assert.equal(mergeMessages([at("stopping")],[at("running")])[0].job.status,"stopping");
  // The first terminal state stands against a later conflicting one.
  assert.equal(mergeMessages([at("completed")],[at("unknown")])[0].job.status,"completed");
  assert.equal(mergeMessages([at("unknown")],[at("completed")])[0].job.status,"unknown");
  // Forward progress still applies.
  assert.equal(mergeMessages([at("awaiting_owner")],[at("running")])[0].job.status,"running");
  assert.equal(mergeMessages([at("running")],[at("completed")])[0].job.status,"completed");
  // An approval offer never regresses to an older token/expiry.
  const offer=(token,expiresAt)=>({id:"m",seq:1,job:{id:"j",status:"awaiting_owner",review:{available:true,token,expiresAt}}});
  assert.equal(mergeMessages([offer("new",2000)],[offer("old",1000)])[0].job.review.token,"new");
  assert.equal(mergeMessages([offer("old",1000)],[offer("new",2000)])[0].job.review.token,"new");
  // A newer denial/expiry (higher server version, no expiry of its own) must
  // not be overwritten by the older live offer it replaced...
  const denied=version=>({id:"m",seq:1,job:{id:"j",status:"awaiting_owner",version,review:{available:false}}});
  const live=version=>({id:"m",seq:1,job:{id:"j",status:"awaiting_owner",version,
    review:{available:true,token:"t",expiresAt:9999}}});
  assert.equal(mergeMessages([live([1,1])],[denied([1,2])])[0].job.review.available,false);
  // ...and a delayed older denial must not kill a newer live offer.
  assert.equal(mergeMessages([live([1,2])],[denied([1,1])])[0].job.review.available,true);
  // Across a Hub restart the epoch dominates: a recovered unknown from the
  // new epoch wins over a delayed pre-restart running snapshot, however far
  // the old sequence had advanced (many jobs read, or a rolled-back clock).
  const running=version=>({id:"m",seq:1,job:{id:"j",status:"running",version}});
  const unknown=version=>({id:"m",seq:1,job:{id:"j",status:"unknown",version}});
  assert.equal(mergeMessages([running([1,500])],[unknown([2,1])])[0].job.status,"unknown");
  assert.equal(mergeMessages([unknown([2,1])],[running([1,500])])[0].job.status,"unknown");
});
test("existing unsafe data modes and symlinks fail closed",{skip:process.platform==="win32"},()=>temporary(root=>{
  prepareDirectory(root);
  chmodSync(root,0o755);assert.throws(()=>prepareDirectory(root));chmodSync(root,0o700);
  const db=join(root,"hub.sqlite");writeFileSync(db,"synthetic");chmodSync(db,0o644);assert.throws(()=>prepareDirectory(root));chmodSync(db,0o600);
  symlinkSync(join(root,"absent"),db+"-wal");assert.throws(()=>prepareDirectory(root));
}));

test("static UI and API share origin guards, no-store and no wildcard fallback",async()=>{
  const root=mkdtempSync(join(tmpdir(),"yoriai-ui-route-"));
  const db=openStore(":memory:");
  let server;
  try {
    mkdirSync(join(root,"assets"));
    for(const file of ["index.html","sw.js","manifest.webmanifest","icon.svg"])writeFileSync(join(root,file),"fixture");
    server=createHubServer(db,{webRoot:root}).listen(0,"127.0.0.1");
    await once(server,"listening");
    const base="http://127.0.0.1:"+server.address().port, rootPage=await fetch(base);
    assert.equal(rootPage.status,200);assert.match(rootPage.headers.get("content-type"),/^text\/html/);
    assert.match(rootPage.headers.get("content-security-policy"),/frame-ancestors 'none'/);
    assert.equal(rootPage.headers.get("cache-control"),"no-store");
    const rooms=await fetch(base+"/api/rooms");assert.equal(rooms.headers.get("cache-control"),"no-store");
    for(const path of ["/package.json","/data/hub/hub.sqlite","/assets/absent.js","/private"])
      assert.equal((await fetch(base+path)).status,404);
    assert.equal((await fetch(base,{headers:{Origin:"https://elsewhere.invalid"}})).status,403);
    assert.equal((await fetch(base+"/sw.js",{headers:{"Sec-Fetch-Site":"cross-site"}})).status,403);
  } finally {
    if(server)await new Promise(done=>server.close(done));db.close();rmSync(root,{recursive:true,force:true});
  }
});

test("review mutations keep keyset order and cursor when reconfirming an old request",()=>{
  const recent={id:"newer",status:"pending"},seen={id:"seen",status:"pending"};
  const page={people:[],reviews:[recent,seen],nextBefore:seen.id};
  const old={id:"unloaded-old",status:"completed"};
  const result=row=>({people:[],reviews:[row],changedReview:row,nextBefore:null});
  const replay=mergeReviewMutation(page,result(old),false);
  assert.deepEqual(replay.reviews,[recent,seen]);assert.equal(replay.nextBefore,seen.id);
  const completed={...seen,status:"completed"};
  const update=mergeReviewMutation(replay,result(completed),false);
  assert.deepEqual(update.reviews,[recent,completed]);assert.equal(update.nextBefore,seen.id);
  const fresh={id:"just-created",status:"pending"};
  const inserted=mergeReviewMutation(update,result(fresh),true);
  assert.deepEqual(inserted.reviews,[fresh,recent,completed]);assert.equal(inserted.nextBefore,seen.id);
  assert.deepEqual(mergeReviewMutation(inserted,result(fresh),false),inserted);
});

test("room snapshots neither resurrect a departed guest nor remove a rejoined guest",()=>{
  const snapshot=(roomId,revision,joined)=>({roomId,revision,candidates:[{id:"G",joined,revision}]});
  const joined=snapshot("a",1,true),left=snapshot("a",2,false),back=snapshot("a",3,true);
  assert.equal(newerRoster("a",left,joined),left);assert.equal(newerRoster("a",back,left),back);
  assert.equal(newerRoster("a",back,snapshot("b",99,false)),back);
  assert.equal(newerRoster("a",joined,left),left);assert.equal(newerRoster("a",left,back),back);
});
