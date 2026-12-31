import {MockParticipants} from "./MockParticipants.jsx";
import {ReviewBoard} from "./ReviewBoard.jsx";
import {ManualMuse} from "./ManualMuse.jsx";
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import * as Dialog from "@radix-ui/react-dialog";
import { AtSign, Check, Hash, Layers, Menu, MessageSquare, Plus, Send, X, RotateCw } from "lucide-react";
import { jobAction, addRoom, historyWindow, jobRows, listRooms, members, mergeMessages, newerRoster, send } from "./api.mjs";
import { diagnoseSynthetic } from "../../../packages/codex-adapter/diagnostics.mjs";
import "./tokens.css";
import s from "./ui.module.css";

function Icon({as: Shape}) { return <Shape aria-hidden="true" size={18} strokeWidth={1.7}/>; }
function CreateRoom({onRoom,disabled}) {
  const [open,setOpen]=useState(false), [name,setName]=useState(""), [error,setError]=useState("");
  const [phase,setPhase]=useState("edit"), pending=useRef(null), busy=useRef(false);
  const lock=phase!=="edit";
  function toggle(value) {
    if (!value && lock) return;
    setOpen(value); setName(""); setError("");
  }
  async function submit(e) {
    e.preventDefault();
    if (busy.current || !name.trim()) return;
    busy.current=true; setPhase("saving"); setError("");
    pending.current ??= {name:name.trim(),requestId:crypto.randomUUID()};
    try {
      const {room}=await addRoom(pending.current);
      pending.current=null; setPhase("edit"); setOpen(false); setName(""); onRoom(room);
    } catch(e) {
      setError(e.message); setPhase(e.unknown?"unknown":"edit");
      if (!e.unknown) pending.current=null;
    } finally { busy.current=false; }
  }
  return <Dialog.Root open={open} onOpenChange={toggle}><Dialog.Trigger asChild>
    <button className={s.create} disabled={disabled}><Icon as={Plus}/>部屋を作る</button></Dialog.Trigger>
    <Dialog.Portal><Dialog.Overlay className={s.overlay}/><Dialog.Content className={s.dialog}>
      <Dialog.Title>新しい部屋</Dialog.Title><Dialog.Description>相談したいことに、名前をつけましょう。</Dialog.Description>
      <form onSubmit={submit}><label htmlFor="roomName">部屋の名前</label>
        <input id="roomName" autoComplete="off" placeholder="例：週末の作戦会議" maxLength={80} readOnly={lock} value={name} onChange={e=>setName(e.target.value)}/>
        {error && <p role="alert" className={s.alert}>{error}</p>}
        <div className={s.actions}><Dialog.Close asChild><button type="button" disabled={lock}>戻る</button></Dialog.Close>
          {phase==="unknown" && <button type="button" onClick={()=>{pending.current=null;setPhase("edit");setOpen(false);onRoom(null);}}>一覧で確認</button>}
          <button className={s.primary} disabled={phase==="saving"||!name.trim()}>{phase==="saving"?"作成中…":phase==="unknown"?"同じ内容で確認":"作成する"}</button></div>
      </form></Dialog.Content></Dialog.Portal></Dialog.Root>;
}

function App() {
  const [rooms,setRooms]=useState([]), [roomId,setRoomId]=useState(""), [listOpen,setListOpen]=useState(false);
  const [loaded,setLoaded]=useState(false), [error,setError]=useState(""), [refresh,setRefresh]=useState(0), [locked,setLocked]=useState(false);
  const menuButton=useRef(null);
  function enter(id) {
    setRoomId(id); setListOpen(false);
    window.history.replaceState(null,"","#"+id);
  }
  useEffect(()=>{
    const ctrl=new AbortController(); setError("");setLoaded(false);
    listRooms(ctrl.signal).then(({rooms})=>{
      if(ctrl.signal.aborted)return;
      setRooms(rooms);setLoaded(true);
      const wanted=location.hash.slice(1), room=rooms.find(r=>r.id===wanted)??rooms[0];
      if(room)enter(room.id);
    }).catch(e=>{if(!ctrl.signal.aborted)setError(e.message);});
    return ()=>ctrl.abort();
  },[refresh]);
  function created(room) {
    if(!room){setRefresh(n=>n+1);return;}
    setRooms(list=>list.some(r=>r.id===room.id)?list:[...list,room]); enter(room.id);
  }
  const active=rooms.find(r=>r.id===roomId);
  return <div className={s.shell}><header className={s.mast}><span className={s.brand}><Icon as={Layers}/>寄り合い</span>
    <span className={s.wordmark}>YORIAI</span><span className={s.local}>ローカル専用</span></header>
    <div className={s.layout}><aside id="roomNav" className={s.sidebar+" "+(listOpen?s.expanded:"")} aria-label="部屋の一覧">
      <div className={s.sideHeading}><h2>部屋一覧</h2><button className={s.mobile} onClick={()=>{setListOpen(false);menuButton.current?.focus();}} aria-label="一覧を閉じる"><Icon as={X}/></button></div>
      <CreateRoom disabled={locked||!loaded} onRoom={created}/>
      <nav aria-label="部屋を選ぶ">{rooms.map(r=><button key={r.id} aria-current={r.id===roomId?"page":undefined} disabled={locked} className={s.roomLink}
        onClick={()=>enter(r.id)}><Icon as={Hash}/><span>{r.name}</span></button>)}</nav>
      <div className={s.sideNote}>この端末のHubに保存します。</div></aside>
    <main className={s.main}><div className={s.top}><button ref={menuButton} className={s.mobile} disabled={locked} aria-controls="roomNav" aria-expanded={listOpen} onClick={()=>setListOpen(n=>!n)}><Icon as={Menu}/>部屋一覧</button>
      <div><div className={s.eyebrow}>談話室</div><h1>{active?.name??"寄り合いを始める"}</h1></div></div>
      {error?<div className={s.blank}><p role="alert">{error}</p><button onClick={()=>setRefresh(n=>n+1)}>再接続する</button></div>
      :active?<Conversation key={active.id} room={active} setLocked={setLocked}/>
      :<div className={s.blank}><Icon as={MessageSquare}/><h2>{loaded?"最初の部屋を作りましょう":"部屋を読み込み中…"}</h2>
        {loaded&&<><p>ここはあなたとMock参加者の談話室です。<br/>部屋ごとに相談の記録が残ります。</p><CreateRoom disabled={false} onRoom={created}/></>}</div>}</main>
    </div></div>;
}

const realCodexStatus = diagnoseSynthetic(); // No real diagnostic is run by the preview.
const jobLabels = {
  awaiting_owner:"未承認", running:"応答中", stopping:"停止を要求しました。終了を確認中…",
  cancelled:"取り消し・停止済み", failed:"応答に失敗しました。",
  unknown:"結果は未確定です。自動再送しません。", completed:"応答済み",
};

function Job({message, onUpdate}) {
  const {job, roomId, seq} = message;
  const [busy,setBusy]=useState(false), [warning,setWarning]=useState("");
  const [check,setCheck]=useState(0);
  const waiting=job.status==="awaiting_owner", running=job.status==="running";
  useEffect(()=>{
    if (busy || (!check && !running && job.status!=="stopping")) return;
    const ctrl=new AbortController();
    let timer;
    async function refresh() {
      try {
        const rows=await jobRows(roomId,ctrl.signal,seq);
        if(ctrl.signal.aborted)return;
        onUpdate(prev=>mergeMessages(prev,rows));
        setCheck(0);
        // Keep polling while this job is known active, even if this response
        // was a stale snapshot from before it started; only a terminal
        // status (or a genuinely awaiting one) ends the loop.
        const status=rows.find(m=>m.seq===seq)?.job?.status;
        if(["running","stopping"].includes(status) ||
            (["running","stopping"].includes(job.status) && status==="awaiting_owner"))
          timer=setTimeout(refresh,400);
      } catch {
        if(!ctrl.signal.aborted) setWarning("Hubに接続できず、結果は未確定です。");
      }
    }
    timer=setTimeout(refresh,check?0:400);
    return ()=>{ctrl.abort();clearTimeout(timer);};
  },[busy,check,running,job.status,roomId,seq,onUpdate]);
  async function act(action) {
    setBusy(true);setWarning("");
    try {
      await jobAction(roomId,job.id,action,action==="approve"?{token:job.review.token}:{});
    } catch(e) {
      setWarning(e.unknown?"操作結果は未確定です。履歴を確認してください。":"状態または承認期限が変わりました。最新の依頼を確認してください。");
    } finally {setBusy(false);setCheck(n=>n+1);}
  }
  return <div className={s.job}>
    <div role="status" className={["unknown","failed"].includes(job.status)?s.alert:s.status}>
      Codex (Mock)・{jobLabels[job.status]}
      {waiting && (job.review.available
        ? "（この本文のみ・"+new Date(job.review.expiresAt).toLocaleTimeString("ja-JP")+"まで）"
        : "・安全性を確認できないため実行できません。")}
    </div>
    {warning&&<div role="alert" className={s.alert}>{warning}
      <button onClick={()=>{setWarning("");setCheck(n=>n+1);}}>状態を確認</button></div>}
    {waiting&&job.review.available&&<button disabled={busy||!!check} onClick={()=>act("approve")}>今回だけ承認</button>}
    {(waiting||running)&&<button disabled={busy||!!check} onClick={()=>act("cancel")}>{waiting?"取り消す":"停止"}</button>}
  </div>;
}

function Conversation({room,setLocked}) {
  const [roster,setRoster]=useState(null), [log,setLog]=useState([]), [reload,setReload]=useState(0);
  const [ready,setReady]=useState(false), [loadError,setLoadError]=useState("");
  const [text,setText]=useState(""), [targets,setTargets]=useState([]), [pick,setPick]=useState(false), [index,setIndex]=useState(0);
  const [phase,setPhase]=useState("edit"), [note,setNote]=useState(""), [error,setError]=useState("");
  const editor=useRef(null), pane=useRef(null), choices=useRef(null), pending=useRef(null), busy=useRef(false), openButton=useRef(null), typing=useRef(false);
  const oldBusy=useRef(false), oldAbort=useRef(null), anchor=useRef(null), stick=useRef(true);
  const [loadingOlder,setLoadingOlder]=useState(false), [olderError,setOlderError]=useState("");
  // Appends from another tab can leave a gap above the newly loaded tail. Each
  // gap is traversed using its first newer row, never an offset into a moving list.
  const gaps=log.filter((m,i)=>m.seq>(i?log[i-1].seq:0)+1);
  function rememberAnchor(){
    const box=pane.current;if(!box)return;
    const top=box.getBoundingClientRect().top;
    const row=Array.from(box.querySelectorAll("[data-seq]")).find(el=>el.getBoundingClientRect().bottom>top);
    if(row)anchor.current={seq:row.dataset.seq,y:row.getBoundingClientRect().top};
  }
  async function loadOlder(cursor=gaps.at(-1)?.id){
    if(!cursor||oldBusy.current)return;
    const ctrl=new AbortController();oldAbort.current=ctrl;oldBusy.current=true;setLoadingOlder(true);setOlderError("");
    try{
      const page=await historyWindow(room.id,ctrl.signal,cursor);
      if(ctrl.signal.aborted)return;
      rememberAnchor();
      setLog(prev=>mergeMessages(prev,page.messages));
    }catch(e){if(!ctrl.signal.aborted)setOlderError(e.message);}
    finally{if(!ctrl.signal.aborted){oldBusy.current=false;setLoadingOlder(false);}}
  }
  useEffect(()=>()=>oldAbort.current?.abort(),[]);
  const paging={canLoadOlder:gaps.length>0,loadingOlder,loadOlder:()=>loadOlder(),olderError};
  const selectedRevision=useRef(new Map());
  const mergePeople=useCallback(data=>setRoster(prev=>newerRoster(room.id,prev,data)),[room.id]);
  const people=roster?.members??[], guests=roster?.candidates??[];
  const outdated=targets.filter(t=>{
    const c=guests.find(c=>c.id===t);
    return c&&(!c.joined||c.revision!==selectedRevision.current.get(t));
  });
  const candidates=people.filter(p=>p.kind==="agent"&&p.active&&!targets.includes(p.id));
  const lock=phase!=="edit";
  function focusEditor(){requestAnimationFrame(()=>editor.current?.focus());}
  function pickMember(id) {const guest=guests.find(c=>c.id===id);if(guest)selectedRevision.current.set(id,guest.revision);if(typing.current)setText(t=>t.endsWith("@")?t.slice(0,-1):t);typing.current=false;setTargets(prev=>prev.includes(id)?prev:[...prev,id]);setPick(false);focusEditor();}
  useEffect(()=>{
    const ctrl=new AbortController();
    setLoadError("");
    Promise.all([members(room.id,ctrl.signal),historyWindow(room.id,ctrl.signal)]).then(([data,rows])=>{
      if(ctrl.signal.aborted)return;
      mergePeople(data);setLog(prev=>mergeMessages(prev,rows.messages));setReady(true);
    }).catch(e=>{if(!ctrl.signal.aborted)setLoadError(e.message);});
    return ()=>ctrl.abort();
  },[room.id,reload,mergePeople]);
  useLayoutEffect(()=>{
    const box=pane.current;if(!box)return;
    const keep=anchor.current;anchor.current=null;
    if(keep){
      const el=box.querySelector('[data-seq="'+keep.seq+'"]');
      if(el)box.scrollTop+=el.getBoundingClientRect().top-keep.y;
    }else if(stick.current)box.scrollTop=box.scrollHeight;
  },[log]);
  useEffect(()=>{if(pick&&!typing.current)choices.current?.focus();},[pick]);
  function openPicker(fromTyping=false){if(!lock && candidates.length){typing.current=fromTyping;setIndex(0);setPick(true);}}
  async function submit() {
    if (!ready || busy.current || !text.trim() || (!pending.current && outdated.length))return;
    busy.current=true; setPhase("sending");setLocked(true);setNote("");setError("");setPick(false);
    if(!pending.current){
      const versions=Object.fromEntries(targets.filter(t=>selectedRevision.current.has(t)).map(t=>[t,selectedRevision.current.get(t)]));
      pending.current={requestId:crypto.randomUUID(),text:text.trim(),targets:[...targets],...(Object.keys(versions).length?{targetRevisions:versions}:{})};
    }
    try {
      const result=await send(room.id,pending.current);
      setLog(prev=>mergeMessages(prev,result.messages));setText("");setTargets([]);setPhase("edit");
      setNote(result.duplicate?"保存済みの送信を確認しました。":"送信しました。");pending.current=null;setLocked(false);focusEditor();
    } catch(e) {
      setError(e.message);setPhase(e.unknown?"unknown":"edit");
      if(!e.unknown){pending.current=null;setLocked(false);if(e.rosterChanged)setReload(n=>n+1);}
    } finally { busy.current=false; }
  }
  const names=Object.fromEntries([...people,...guests].map(p=>[p.id,p.name]));
  function closePicker(){setPick(false);if(typing.current)focusEditor();else openButton.current?.focus();}
  return <><section className={s.thread} ref={pane} onScroll={e=>{const b=e.currentTarget;stick.current=b.scrollHeight-b.scrollTop-b.clientHeight<4;}} aria-label="会話履歴">
    {loadError?<div role="alert">{loadError} <button onClick={()=>setReload(n=>n+1)}>履歴を再取得</button></div>
    :!ready?<p>履歴を読み込み中…</p>:!log.length?<div className={s.intro}><Icon as={MessageSquare}/><h2>最初のひとことをどうぞ。</h2>
        <p>自分だけのメモも、参加者への相談もここに。<br/>返信がほしい相手は「宛先」で選べます。</p></div>
    : <>{olderError&&<p role="alert">{olderError}</p>}<ol className={s.messages}>{log.map((m,i)=><li key={m.id} className={m.kind==="human"?s.mine:s.theirs}>
      {m.seq>(i?log[i-1].seq:0)+1&&<button disabled={loadingOlder} onClick={()=>loadOlder(m.id)}>以前の発言を読み込む</button>}
      <div data-seq={m.seq}><div className={s.byline}><strong>{m.provenance==="manual-muse"?"あなたが手動取り込み（Muse返信・出所未確認）":names[m.senderId]??"参加者"}</strong><time dateTime={m.createdAt} title={new Date(m.createdAt).toLocaleString("ja-JP")}>{new Date(m.createdAt).toLocaleTimeString("ja-JP",{hour:"2-digit",minute:"2-digit"})}</time></div>
      <div className={s.bubble}>{m.targets.length>0&&<div className={s.to}>{m.targets.map(t=>"@"+(names[t]??"参加者")).join("、")}</div>}{m.text}</div>{m.job&&<Job message={m} onUpdate={setLog}/>}</div></li>)}</ol></>}
    </section><section className={s.composer} aria-label="発言を書く">
      <div className={s.tools}><button ref={openButton} aria-haspopup="listbox" aria-expanded={pick} onClick={()=>openPicker()} disabled={!ready||lock||!candidates.length}><Icon as={AtSign}/>宛先</button>
        <MockParticipants snapshot={roster} room={room} disabled={!ready||lock} onMembers={mergePeople}/>
        <ReviewBoard paging={paging} room={room} log={log} disabled={!ready||lock} onHistory={()=>setReload(n=>n+1)}/>
        <ManualMuse paging={paging} room={room} log={log} disabled={!ready||lock} onImport={rows=>rows?setLog(prev=>mergeMessages(prev,rows)):setReload(n=>n+1)}/>
        {targets.map(t=><button key={t} disabled={lock} className={s.chip} aria-label={names[t]+"を宛先から外す"} onClick={()=>setTargets(targets.filter(v=>v!==t))}><Icon as={Check}/>{names[t]}<Icon as={X}/></button>)}
      </div>
      {outdated.length>0&&<p role="status" className={s.alert}>参加状態が変わった宛先：{outdated.map(t=>names[t]).join("、")}。送信せず、宛先を外して選び直してください。</p>}
      {pick&&candidates.length>0&&<div ref={choices} tabIndex={0} role="listbox" aria-label="宛先の候補" aria-activedescendant={"member-"+index} className={s.options}
        onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setPick(false);}}
        onKeyDown={e=>{
          if(e.nativeEvent.isComposing)return;
          if(e.key==="ArrowDown"||e.key==="ArrowUp"){e.preventDefault();setIndex((index+(e.key==="ArrowDown"?1:-1)+candidates.length)%candidates.length);}
          if(e.key==="Enter"||e.key===" "){e.preventDefault();if(candidates[index])pickMember(candidates[index].id);}
          if(e.key==="Escape"){e.preventDefault();closePicker();}
        }}>{candidates.map((m,i)=><div id={"member-"+i} key={m.id} role="option" aria-selected={i===index} onMouseDown={e=>e.preventDefault()} onClick={()=>pickMember(m.id)}>{m.name}</div>)}</div>}
      <label className={s.sr} htmlFor="message">メッセージ</label>
      <textarea id="message" ref={editor} rows={2} maxLength={2000} placeholder="この部屋に書き込む…" value={text} readOnly={lock} disabled={!ready}
        onChange={e=>{setText(e.target.value);if(typing.current&&!e.target.value.endsWith("@"))setPick(false);}} onKeyDown={e=>{
          if(e.nativeEvent.isComposing||e.keyCode===229||lock)return;
          if(e.key==="@"&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&(!text||/\s$/.test(text))&&e.currentTarget.selectionStart===text.length){openPicker(true);}
          if(pick&&e.key==="ArrowDown"){e.preventDefault();choices.current?.focus();}
          if(pick&&e.key==="Escape"){e.preventDefault();setPick(false);}
          if(e.key==="Enter"&&(e.ctrlKey||e.metaKey)){e.preventDefault();submit();}
        }}/>
      <div className={s.sendrow}><small>本文の @ だけでは呼び出しません。</small>
        <button className={s.primary} disabled={!ready||!text.trim()||lock||outdated.length>0} onClick={submit}><Icon as={Send}/>{phase==="sending"?"送信中…":"送信"}</button></div>
      {error&&<div role="alert" className={s.alert}>{error} {phase==="unknown"&&<button onClick={submit}><Icon as={RotateCw}/>同じ内容で確認</button>}
        {phase==="unknown"&&<button onClick={()=>{pending.current=null;setPhase("edit");setText("");setTargets([]);setError("");setLocked(false);setReload(n=>n+1);}}>再送せず履歴を見る</button>}</div>}
      <div className={s.status} role="status">{note&&<span>{note}</span>} 実Codexは未接続・Mockのみ。{realCodexStatus.message}</div>
    </section></>;
}
createRoot(document.getElementById("root")).render(<App/>);

// The optional shell handles disconnected navigation only; chat needs the Hub.
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(()=>{});
