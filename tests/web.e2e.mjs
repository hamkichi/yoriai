// Build first. The test owns its temporary DB; a busy native port fails without touching its occupant.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chromium } from "playwright";

const origin="http://127.0.0.1:4318", dir=mkdtempSync(join(tmpdir(),"yoriai-browser-"));
let child, browser;
async function start() {
  child=spawn(process.execPath,["apps/hub/main.mjs","--data-dir",dir],{stdio:["ignore","pipe","pipe"]});
  await new Promise((resolve,reject)=>{
    child.once("error",reject);child.once("exit",()=>reject(new Error("Hub did not start (port 4318 may be busy)")));
    child.stdout.once("data",data=>data.toString().includes("127.0.0.1:4318")?resolve():reject(new Error("unexpected Hub startup")));
  });
}
async function stop() {
  if(!child||child.exitCode!==null||child.signalCode)return;
  const exited=once(child,"exit");child.kill("SIGTERM");await exited;
}
async function button(page,name) {return page.getByRole("button",{name,exact:true}).filter({visible:true}).first().click();}
async function shown(locator) {await locator.waitFor({state:"visible",timeout:8000});}
async function count(page,n) {await page.waitForFunction(n=>document.querySelectorAll("ol li").length===n,n,{timeout:8000});}
async function expandHistory(page,total) {
  await count(page,Math.min(50,total));
  let n=Math.min(50,total);
  while(n<total){
    const region=page.getByRole("region",{name:"会話履歴"});
    await region.evaluate(e=>{e.scrollTop=0;});
    const anchor=await region.locator("[data-seq]").first().evaluate(e=>({seq:e.dataset.seq,top:e.getBoundingClientRect().top}));
    await region.getByRole("button",{name:"以前の発言を読み込む"}).first().click();
    n=Math.min(total,n+50);await count(page,n);
    const y=await region.locator('[data-seq="'+anchor.seq+'"]').evaluate(e=>e.getBoundingClientRect().top);
    assert.ok(Math.abs(y-anchor.top)<4,"visible message anchor moved on prepend: "+(y-anchor.top));
  }
}
async function dialogHistory(dialog,select,targetId){
  const initially=await select.locator("option").last().getAttribute("value");
  await select.selectOption(initially);
  while(await select.locator('option[value="'+targetId+'"]').count()===0) {
    const count=await select.locator("option").count();
    await dialog.getByRole("button",{name:"以前の発言を読み込む",exact:true}).click();
    await select.locator("option").nth(count).waitFor({state:"attached"});
    assert.equal(await select.inputValue(),initially);
  }
}
async function fits(page) {
  const layout=await page.evaluate(()=>({doc:document.documentElement.scrollWidth,w:innerWidth,
    main:document.querySelector("main").getBoundingClientRect().right,
    send:document.querySelector("#message")?.getBoundingClientRect().right??0}));
  assert.ok(layout.doc<=layout.w && layout.main<=layout.w+1 && layout.send<=layout.w+1,JSON.stringify(layout));
}
async function makeRoom(page,width,name) {
  const visible=page.getByRole("button",{name:"部屋を作る",exact:true}).filter({visible:true});
  if(!(await visible.count()) && width<700)await button(page,"部屋一覧");
  await button(page,"部屋を作る");
  const input=page.getByLabel("部屋の名前");
  await shown(input);
  assert.equal(await input.evaluate(e=>e===document.activeElement),true);
  await input.fill(name);await button(page,"作成する");
  await shown(page.getByRole("heading",{name,exact:true}));await shown(page.getByLabel("メッセージ",{exact:true}));
  await page.waitForFunction(()=>!document.querySelector("#message").disabled);
}
async function get(page,path) {
  const r=await page.request.get(origin+path);assert.equal(r.status(),200);return r.json();
}
try {
  await start();
  browser=await chromium.launch({headless:true,...(process.argv[2]?{executablePath:process.argv[2]}:{})});
  console.log("Chromium",browser.version());
  for(const width of [320,390,1280]){
    const page=await browser.newPage({viewport:{width,height:800}}),external=[],errors=[];
    // Record before the initial navigation. Block any unexpected outgoing page request.
    page.context().on("request",r=>{if(new URL(r.url()).origin!==origin)external.push(r.url());});
    await page.context().route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
    page.on("pageerror",e=>errors.push(e.message));
    await page.goto(origin);
    await page.waitForFunction(()=>document.querySelector("h1")&&![...document.querySelectorAll("button")].filter(b=>b.textContent==="部屋を作る").every(b=>b.disabled));
    await makeRoom(page,width,"談話室 "+width);
    await fits(page);
    const edit=page.getByLabel("メッセージ",{exact:true}),list=page.getByRole("listbox",{name:"宛先の候補"});
    // Starting a literal @ may suggest a recipient but must not steal focus or dispatch.
    await edit.focus();await edit.press("@");await shown(list);
    assert.equal(await edit.evaluate(e=>e===document.activeElement),true);
    await edit.pressSequentially("writer");await edit.press("Enter");await edit.pressSequentially(" <b>plain</b>");
    await button(page,"送信");await count(page,1);
    assert.equal(await page.locator("ol b").count(),0);
    await edit.fill("案を見てください");
    await button(page,"宛先");await shown(list);await list.press("ArrowDown");await list.press("Enter");
    await shown(page.getByRole("button",{name:"レビュー係 (Mock)を宛先から外す"}));
    await edit.press("Control+Enter");await count(page,3);
    assert.match(await page.locator("ol li").last().innerText(),/レビュー係.*受け取り/);
    const id=new URL(page.url()).hash.slice(1),path="/api/rooms/"+id+"/messages";
    const rows=(await get(page,path)).messages;assert.deepEqual(rows[0].targets,[]);assert.deepEqual(rows[1].targets,[id+":reviewer"]);
    // The browser loses the response AFTER the real Hub has committed it.
    let attempts=[], release;
    const hold=new Promise(resolve=>{release=resolve;});
    await page.route("**"+path,async route=>{
      if(route.request().method()!=="POST")return route.continue();
      attempts.push(route.request().postDataJSON());
      if(attempts.length===1){await hold;assert.equal((await route.fetch()).status(),201);await route.abort("failed");}
      else await route.continue();
    });
    await edit.fill("配達の確認");await button(page,"送信");await shown(page.getByRole("button",{name:"送信中…"}));
    assert.equal(await page.getByRole("button",{name:"送信中…"}).isDisabled(),true);await edit.press("Control+Enter");release();
    await shown(page.getByRole("alert"));
    assert.match(await page.getByRole("alert").innerText(),/未確定/);assert.equal(await edit.isEditable(),false);
    assert.equal(attempts.length,1);await button(page,"同じ内容で確認");await count(page,4);
    assert.deepEqual(attempts,[attempts[0],attempts[0]]);
    await shown(page.getByText("保存済みの送信を確認しました。",{exact:true}));
    await page.unroute("**"+path);
    await page.route("**"+path,route=>route.request().method()==="POST"?route.fulfill({status:429,contentType:"application/json",body:'{"error":"message_limit"}'}):route.continue());
    await edit.fill("断られた発言");await button(page,"送信");await shown(page.getByText(/上限に達しました/));
    assert.equal(await edit.inputValue(),"断られた発言");await count(page,4);await page.unroute("**"+path);
    await page.reload();await count(page,4);assert.equal(await edit.inputValue(),"");
    // Page through the Hub boundary. Synthetic rows deliberately bypass repetitive UI entry.
    for(let i=0;i<98;i++){
      const r=await page.request.post(origin+path,{headers:{Origin:origin},data:{requestId:"page-"+i,text:"資料 "+i,targets:[]}});
      assert.equal(r.status(),201);
    }
    await page.reload();await expandHistory(page,102);await fits(page);
    // Restart the actual Node process, retaining its temporary SQLite directory.
    await stop();await start();await page.reload();await expandHistory(page,102);
    assert.equal(await page.locator("ol li").last().getByText("資料 97",{exact:true}).count(),1);
    for (const outcome of ["stop","complete","disconnect"]) {
      await edit.fill("合成依頼");
      await button(page,"宛先");
      await page.getByRole("option",{name:"Codex (Mock)",exact:true}).click();
      await button(page,"送信");
      await shown(page.getByText(/未承認/));await fits(page);
      await button(page,"今回だけ承認");
      if(outcome==="stop") {
        await button(page,"停止");await shown(page.getByText(/終了を確認中/));
        await shown(page.getByText(/停止済み/));await count(page,103);
      } else if(outcome==="disconnect") {
        await shown(page.getByText(/応答中/));
        await stop();await start();await page.reload();await expandHistory(page,106);
        await shown(page.getByText(/結果は未確定です。自動再送しません/));
        await shown(page.getByText(/実Codexは未接続.*未診断。料金条件未確認：送信していません/));
        await fits(page);
        const job=(await get(page,path+"?after=105")).messages[0].job;
        assert.equal(job.status,"unknown");
        assert.equal(job.billingSafety,"unknown");
      } else {
        await count(page,105);
        await stop();await start();await page.reload();await expandHistory(page,105);
        await shown(page.getByText("Codex (Mock) が依頼を受け取りました。",{exact:true}));
      }
    }
    // A delayed history snapshot from before approval must not move the job
    // back to awaiting or hide the stop button once it is running.
    await edit.fill("遅延応答の確認");
    await button(page,"宛先");
    await page.getByRole("option",{name:"Codex (Mock)",exact:true}).click();
    await button(page,"送信");
    await shown(page.getByText(/未承認/));
    const before=await page.locator("ol li").count();
    const stale=await get(page,path+"?after="+(before-1));
    assert.equal(stale.messages[0].job.status,"awaiting_owner");
    let polls=0;
    const delayStale=async route=>{
      if(route.request().method()==="GET"&&route.request().url().includes("after=")){
        polls++;
        if(polls===2)return route.fulfill({status:200,contentType:"application/json",body:JSON.stringify(stale)});
      }
      return route.continue();
    };
    await page.route("**"+path+"*",delayStale);
    await button(page,"今回だけ承認");
    await shown(page.getByText(/応答中/));
    for(let i=0;i<100&&polls<2;i++)await page.waitForTimeout(50);
    assert.ok(polls>=2,"stale poll was delivered");
    await page.waitForTimeout(150);
    assert.equal(await page.getByText(/未承認/).count(),0);
    await shown(page.getByText(/応答中/));
    await shown(page.getByRole("button",{name:"停止",exact:true}));
    await page.unroute("**"+path+"*",delayStale);
    await count(page,before+1);
    await shown(page.getByText(/応答済み/).last());
    // Inspect only a synthetic draft. Capture and cancel its navigation before any external handler.
    await page.reload();await count(page,50);
    const marker="fixture-"+crypto.randomUUID(), recipient=marker+"@muse.ai", wire=[];
    page.on("request",req=>wire.push(req.url()+" "+(req.postData()||"")));
    await page.evaluate(()=>{
      window.testDrafts=[];
      document.addEventListener("click",event=>{
        const a=event.target.closest?.("a[href^='mailto:']");
        if(a){event.preventDefault();event.stopImmediatePropagation();window.testDrafts.push(a.getAttribute("href"));}
      },true);
    });
    await button(page,"Muse手動ブリッジ");const dlg=page.getByRole("dialog");
    await dialogHistory(dlg,dlg.getByRole("combobox",{name:"共有する発言",exact:true}),rows[0].id);
    await dlg.getByLabel("共有する発言").selectOption(rows[0].id);
    await dlg.getByLabel("Museのメールアドレス").fill(recipient+"?cc=x");
    await button(page,"内容を確認");await shown(dlg.getByRole("alert"));
    assert.equal(await page.evaluate(()=>window.testDrafts.length),0);
    await dlg.getByLabel("Museのメールアドレス").fill(recipient);await button(page,"内容を確認");
    await shown(dlg.getByText(recipient,{exact:true}));
    assert.equal(await dlg.locator("dd").last().textContent(),rows[0].text);
    assert.equal(await page.evaluate(()=>window.testDrafts.length),0);await fits(page);
    await button(page,"確認して下書きを開く");const drafts=await page.evaluate(()=>window.testDrafts);
    assert.equal(drafts.length,1);const parsed=new URL(drafts[0]);assert.equal(parsed.pathname,recipient);
    assert.equal(parsed.searchParams.get("body"),rows[0].text.replace(/\r\n|\r|\n/g,"\r\n"));
    await button(page,"閉じる");await button(page,"Muse手動ブリッジ");
    assert.equal(await dlg.getByLabel("Museのメールアドレス").inputValue(),"");
    await button(page,"返信の取り込み");const pasted="手動の貼り付け @codex # % 📨";
    await dlg.getByLabel("取り込む返信の本文").fill(pasted);await button(page,"内容を確認");
    await shown(dlg.getByText(pasted,{exact:true}));const size=await page.locator("ol li").count();
    await button(page,"確認して部屋に追加");await count(page,size+1);await page.reload();await count(page,50);
    assert.match(await page.locator("ol li").last().innerText(),/手動取り込み.*出所未確認/);
    const imported=(await get(page,path+"?after="+size)).messages;
    assert.equal(imported.length,1);assert.equal(imported[0].text,pasted);assert.deepEqual(imported[0].targets,[]);
    assert.ok(!imported[0].job);assert.ok(!wire.some(value=>value.includes(marker)));await fits(page);
    await button(page,"役割とレビュー");
    const board=page.getByRole("dialog"), role=board.getByRole("combobox",{name:"設計係 (Mock)の役割",exact:true});
    await shown(role);await role.selectOption("観察");
    await page.waitForFunction(()=>[...document.querySelectorAll("[role=dialog] option")].some(o=>o.textContent==="設計係 (Mock) · 観察"));
    async function review(){
      await board.getByRole("combobox",{name:"対象の発言",exact:true}).selectOption(rows[0].id);
      await board.getByRole("combobox",{name:"レビューの宛先",exact:true}).selectOption(id+":writer");
      await button(page,"この発言のレビューを依頼");await shown(board.getByText("依頼中",{exact:true}));
    }
    await dialogHistory(board,board.getByRole("combobox",{name:"対象の発言",exact:true}),rows[0].id);
    await review();await button(page,"依頼を取り消す");await shown(board.getByText("取消",{exact:true}));
    await review();await fits(page);await button(page,"Mockの返信を生成");
    await shown(board.getByText("完了",{exact:true}));await button(page,"閉じる");
    await count(page,size+2);assert.match(await page.locator("ol li").last().innerText(),/レビュー見本/);
    await page.reload();await count(page,50);await button(page,"役割とレビュー");
    await shown(board.getByText("完了",{exact:true}));await shown(board.getByText("取消",{exact:true}));
    assert.equal(await board.getByText(/^発言 #1 →/).count(),2);
    assert.equal(await role.inputValue(),"観察");await button(page,"閉じる");
    const boardURL=origin+"/api/rooms/"+id+"/review-board";
    async function makeReview(i){
      const r=await page.request.post(boardURL+"/requests",{headers:{Origin:origin},data:{requestId:"page-review-"+i,sourceId:rows[0].id,targetId:id+":reviewer",type:"review"}});
      assert.equal(r.status(),201);
    }
    for(let i=0;i<21;i++)await makeReview(i);
    await button(page,"役割とレビュー");await shown(board.getByText("依頼中",{exact:true}).first());
    assert.equal(await board.getByText("依頼中",{exact:true}).count(),20);
    assert.equal(await board.getByText("完了",{exact:true}).count(),0);
    // Lose the reply after the server saves it, then let another tab advance
    // the latest page. A reconfirmed row outside our snapshot is not new.
    const source=board.getByRole("combobox",{name:"対象の発言",exact:true});
    const target=board.getByRole("combobox",{name:"レビューの宛先",exact:true});
    const selected=await source.locator("option").last().getAttribute("value");
    await source.selectOption(selected);await target.selectOption(id+":writer");
    let lostId;
    const lose=async route=>{
      const res=await route.fetch();assert.equal(res.status(),201);
      lostId=(await res.json()).id;await route.abort("failed");
    };
    await page.route(boardURL+"/requests",lose,{times:1});
    await button(page,"この発言のレビューを依頼");await shown(board.getByText(/結果は未確定/));
    assert.ok(lostId);
    for(let i=21;i<=42;i++)await makeReview(i);
    const earlier=await board.locator("strong").allTextContents();
    await button(page,"同じ操作を確認");await shown(board.getByText(/同じ依頼は保存済み/));
    assert.deepEqual(await board.locator("strong").allTextContents(),earlier);
    assert.equal(await source.inputValue(),selected);assert.equal(await target.inputValue(),id+":writer");
    await button(page,"以前のレビュー依頼を表示");
    await shown(board.getByText("完了",{exact:true}));assert.equal(await board.getByText("依頼中",{exact:true}).count(),21);
    await button(page,"閉じる");
    // Join is an explicit room-scoped local action. Losing a committed response is recovered with a GET, not another POST.
    await makeRoom(page,width,"Mock参加 "+width);
    const invitedRoom=new URL(page.url()).hash.slice(1), guestUrl=origin+"/api/rooms/"+invitedRoom+"/mock-participants";
    let joins=0;
    await page.route(guestUrl,async route=>{
      if(route.request().method()!=="POST")return route.continue();
      joins++;assert.equal((await route.fetch()).status(),201);await route.abort("failed");
    });
    await button(page,"Mockの参加者");
    const invite=page.getByRole("dialog",{name:"Mockの参加と退室"});
    await shown(invite.getByText(/外部への送信はありません/));
    await button(page,"Grok (Mock)を追加");await shown(invite.getByRole("alert"));await fits(page);
    await button(page,"参加状況を読み直す");await shown(invite.getByText("参加済み",{exact:true}));
    assert.equal(joins,1);await page.unroute(guestUrl);await button(page,"閉じる");
    await edit.fill("合成の相談");await button(page,"宛先");
    await list.getByRole("option",{name:"Grok (Mock)",exact:true}).click();await button(page,"送信");await count(page,2);
    assert.match(await page.locator("ol li").last().innerText(),/Grok \(Mock\).*受け取り/);
    await page.reload();await count(page,2);await button(page,"役割とレビュー");
    await shown(board.getByRole("combobox",{name:"Grok (Mock)の役割",exact:true}));
    assert.equal(await board.getByRole("combobox",{name:"レビューの宛先",exact:true}).locator('option').allTextContents().then(v=>v.some(x=>x.includes("Grok"))),false);
    await button(page,"閉じる");
    await edit.fill("退室前の宛先に送らない");await button(page,"宛先");
    await list.getByRole("option",{name:"Grok (Mock)",exact:true}).click();
    await button(page,"Mockの参加者");await button(page,"Grok (Mock)を退室");await shown(invite.getByText("退室済み",{exact:true}));
    await button(page,"閉じる");await shown(page.getByText(/参加状態が変わった宛先/));
    assert.equal(await page.getByRole("button",{name:"送信",exact:true}).isDisabled(),true);
    await button(page,"Mockの参加者");await button(page,"Grok (Mock)を再参加");await shown(invite.getByText("参加済み",{exact:true}));
    await button(page,"閉じる");assert.equal(await page.getByRole("button",{name:"送信",exact:true}).isDisabled(),true);
    await button(page,"Grok (Mock)を宛先から外す");await button(page,"宛先");
    await list.getByRole("option",{name:"Grok (Mock)",exact:true}).click();await button(page,"送信");await count(page,4);
    await button(page,"Mockの参加者");await button(page,"Grok (Mock)を退室");await shown(invite.getByText("退室済み",{exact:true}));
    await button(page,"閉じる");await page.reload();await count(page,4);
    assert.equal(await page.locator("ol li strong").last().innerText(),"Grok (Mock)");
    await button(page,"宛先");assert.equal(await list.getByRole("option",{name:"Grok (Mock)",exact:true}).count(),0);
    await list.press("Escape");await fits(page);
    await makeRoom(page,width,"他の部屋 "+width);await button(page,"宛先");
    assert.equal(await list.getByRole("option",{name:"Grok (Mock)",exact:true}).count(),0);
    await list.press("Escape");await fits(page);
    const r=await page.request.get(origin+"/manifest.webmanifest");assert.equal((await r.json()).display,"standalone");
    await page.evaluate(async()=>{await navigator.serviceWorker.ready;});
    assert.deepEqual(await page.evaluate(async()=>({caches:await caches.keys(),storage:localStorage.length,session:sessionStorage.length})),
      {caches:[],storage:0,session:0});
    await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
    await stop();await page.reload({waitUntil:"domcontentloaded"});await shown(page.getByRole("heading",{name:"Hubに接続できません"}));
    assert.equal(await page.getByText("資料 97",{exact:true}).count(),0);await start();
    assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
    console.log("PASS "+width+"px: create, literal @, keyboard target, retry, refusal, pagination, reload, process restart, Codex Mock approval/stop/reply/unknown, no external request");
    await page.close();
  }
} finally {
  try{await browser?.close();}finally{await stop();rmSync(dir,{recursive:true,force:true});}
}
