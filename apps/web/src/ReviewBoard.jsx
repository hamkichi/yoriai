import React,{useEffect,useRef,useState} from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { ClipboardCheck } from "lucide-react";
import { request,mergeReviewMutation } from "./api.mjs";
import s from "./ui.module.css";

export function ReviewBoard({room,log,disabled,onHistory,paging}) {
  const [open,setOpen]=useState(false);
  return <Dialog.Root open={open} onOpenChange={setOpen}><Dialog.Trigger asChild>
    <button disabled={disabled}><ClipboardCheck size={18} aria-hidden="true"/>役割とレビュー</button>
  </Dialog.Trigger>{open&&<Board paging={paging} room={room} log={log} close={()=>setOpen(false)} onHistory={onHistory}/>}</Dialog.Root>;
}
function Board({room,log,close,onHistory,paging}) {
  const base="/api/rooms/"+room.id+"/review-board";
  const [data,setData]=useState(null),[error,setError]=useState(""),[refresh,setRefresh]=useState(0);
  const [source,setSource]=useState(""),[target,setTarget]=useState(""),[phase,setPhase]=useState("idle");
  const [notice,setNotice]=useState("");
  const busy=useRef(false),pending=useRef(null);
  const locked=phase!=="idle";
  useEffect(()=>{
    const ctrl=new AbortController();
    setData(null);setError("");setNotice("");
    request(base,null,ctrl.signal).then(v=>{if(!ctrl.signal.aborted)setData(v);}).catch(e=>{if(!ctrl.signal.aborted)setError(e.message);});
    return ()=>ctrl.abort();
  },[base,refresh]);
  const olderCtrl=useRef(null);
  useEffect(()=>()=>olderCtrl.current?.abort(),[]);
  async function moreReviews(){
    if(busy.current||!data?.nextBefore)return;
    const ctrl=new AbortController();olderCtrl.current=ctrl;busy.current=true;setPhase("loading");setError("");
    try{
      const page=await request(base+"?before="+encodeURIComponent(data.nextBefore),null,ctrl.signal);
      if(!ctrl.signal.aborted)setData(prev=>({...prev,nextBefore:page.nextBefore,
        reviews:[...prev.reviews,...page.reviews.filter(r=>!prev.reviews.some(p=>p.id===r.id))]}));
    }catch(e){if(!ctrl.signal.aborted)setError(e.message);}
    finally{if(!ctrl.signal.aborted){busy.current=false;setPhase("idle");}}
  }
  async function perform(path,input) {
    if(busy.current)return;
    busy.current=true;pending.current??={path,input};setPhase("saving");setError("");setNotice("");
    const cmd=pending.current;
    try {
      const result=await request(base+cmd.path,cmd.input);
      const board=result.board??result;
      const created=cmd.path==="/requests" && result.duplicate===false;
      setData(prev=>mergeReviewMutation(prev,board,created));
      if(created){setSource("");setTarget("");}
      if(cmd.path==="/requests" && result.duplicate===true)
        setNotice("同じ依頼は保存済みです。新しい依頼は追加していません。一覧にない場合は「最新の状態を読む」から確認できます。");
      if(cmd.path.endsWith("/complete"))onHistory();
      pending.current=null;setPhase("idle");
    }catch(e){
      setError(e.message);
      if(e.unknown)setPhase("unknown");
      else{pending.current=null;setPhase("idle");}
    }finally{busy.current=false;}
  }
  const sourceMessage=log.find(m=>m.id===source);
  return <Dialog.Portal><Dialog.Overlay className={s.overlay}/><Dialog.Content className={s.dialog}
    onEscapeKeyDown={e=>{if(locked)e.preventDefault();}} onInteractOutside={e=>{if(locked)e.preventDefault();}}>
    <Dialog.Title>役割とレビュー</Dialog.Title>
    <Dialog.Description>「{room.name}」の設定です。役割は目印で、権限は変わりません。レビューはローカルの見本です。</Dialog.Description>
    {data?<><h3>参加者の役割</h3>{data.people.map(p=><label key={p.id}>{p.name}の役割{!p.active&&"（退室済み）"}
      <select value={p.label} disabled={locked||!p.active} onChange={e=>perform("/labels",{memberId:p.id,label:e.target.value,revision:p.revision})}>
        {["PM","実装","レビュー","観察"].map(v=><option key={v}>{v}</option>)}</select></label>)}
    <h3>レビューを頼む</h3>{paging.canLoadOlder&&<button disabled={locked||paging.loadingOlder} onClick={paging.loadOlder}>以前の発言を読み込む</button>}
    {paging.olderError&&<p role="alert">{paging.olderError}</p>}<label>対象の発言<select disabled={locked} value={source} onChange={e=>setSource(e.target.value)}>
      <option value="">1件選択してください</option>{log.map(m=><option key={m.id} value={m.id}>#{m.seq} {Array.from(m.text).slice(0,32).join("")}</option>)}</select></label>
    {sourceMessage&&<div className={s.bubble}>{sourceMessage.text}</div>}
    <label>レビューの宛先<select disabled={locked} value={target} onChange={e=>setTarget(e.target.value)}>
      <option value="">Mockを選んでください</option>{data.people.filter(p=>["writer","reviewer"].includes(p.role)).map(p=><option key={p.id} value={p.id}>{p.name} · {p.label}</option>)}</select></label>
    <button className={s.primary} disabled={locked||!sourceMessage||!target} onClick={()=>perform("/requests",{type:"review",requestId:crypto.randomUUID(),sourceId:source,targetId:target})}>この発言のレビューを依頼</button>
    <h3>依頼一覧</h3>{!data.reviews.length&&<p>まだ依頼はありません。</p>}{data.reviews.map(r=><div className={s.reviewRow} key={r.id}>
      <strong>発言 #{r.sourceSeq} → {data.people.find(p=>p.id===r.targetId)?.name}</strong>
      <p>{({pending:"依頼中",completed:"完了",cancelled:"取消"})[r.status]}</p>
      {r.status==="pending"&&<div className={s.actions}><button disabled={locked} onClick={()=>perform("/"+r.id+"/complete",{})}>Mockの返信を生成</button>
        <button disabled={locked} onClick={()=>perform("/"+r.id+"/cancel",{})}>依頼を取り消す</button></div>}
    </div>)}{data.nextBefore&&<button disabled={locked} onClick={moreReviews}>以前のレビュー依頼を表示</button>}</>:!error&&<p>読み込み中…</p>}
    {notice&&<p role="status">{notice}</p>}
    {error&&<p role="alert" className={s.alert}>{error}</p>}{phase==="unknown"&&<button onClick={()=>perform()}>同じ操作を確認</button>}
    {["unknown","idle"].includes(phase)&&<button onClick={()=>{pending.current=null;setPhase("idle");onHistory();setData(null);setRefresh(n=>n+1);}}>最新の状態を読む</button>}
    <button disabled={phase==="saving"||phase==="loading"} onClick={close}>閉じる</button>
  </Dialog.Content></Dialog.Portal>;
}
