import React,{useEffect,useRef,useState} from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { ClipboardCheck } from "lucide-react";
import { request } from "./api.mjs";
import s from "./ui.module.css";

export function ReviewBoard({room,log,disabled,onHistory}) {
  const [open,setOpen]=useState(false);
  return <Dialog.Root open={open} onOpenChange={setOpen}><Dialog.Trigger asChild>
    <button disabled={disabled}><ClipboardCheck size={18} aria-hidden="true"/>役割とレビュー</button>
  </Dialog.Trigger>{open&&<Board room={room} log={log} close={()=>setOpen(false)} onHistory={onHistory}/>}</Dialog.Root>;
}
function Board({room,log,close,onHistory}) {
  const base="/api/rooms/"+room.id+"/review-board";
  const [data,setData]=useState(null),[error,setError]=useState(""),[refresh,setRefresh]=useState(0);
  const [source,setSource]=useState(""),[target,setTarget]=useState(""),[phase,setPhase]=useState("idle");
  const busy=useRef(false),pending=useRef(null);
  const locked=phase!=="idle";
  useEffect(()=>{
    const ctrl=new AbortController();
    setData(null);setError("");
    request(base,null,ctrl.signal).then(v=>{if(!ctrl.signal.aborted)setData(v);}).catch(e=>{if(!ctrl.signal.aborted)setError(e.message);});
    return ()=>ctrl.abort();
  },[base,refresh]);
  async function perform(path,input) {
    if(busy.current)return;
    busy.current=true;pending.current??={path,input};setPhase("saving");setError("");
    const cmd=pending.current;
    try {
      const result=await request(base+cmd.path,cmd.input);
      setData(result.board??result);
      if(cmd.path==="/requests"){setSource("");setTarget("");}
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
    {data?<><h3>参加者の役割</h3>{data.people.map(p=><label key={p.id}>{p.name}の役割
      <select value={p.label} disabled={locked} onChange={e=>perform("/labels",{memberId:p.id,label:e.target.value,revision:p.revision})}>
        {["PM","実装","レビュー","観察"].map(v=><option key={v}>{v}</option>)}</select></label>)}
    <h3>レビューを頼む</h3><label>対象の発言<select disabled={locked} value={source} onChange={e=>setSource(e.target.value)}>
      <option value="">1件選択してください</option>{log.map(m=><option key={m.id} value={m.id}>#{m.seq} {Array.from(m.text).slice(0,32).join("")}</option>)}</select></label>
    {sourceMessage&&<div className={s.bubble}>{sourceMessage.text}</div>}
    <label>レビューの宛先<select disabled={locked} value={target} onChange={e=>setTarget(e.target.value)}>
      <option value="">Mockを選んでください</option>{data.people.filter(p=>["writer","reviewer"].includes(p.role)).map(p=><option key={p.id} value={p.id}>{p.name} · {p.label}</option>)}</select></label>
    <button className={s.primary} disabled={locked||!sourceMessage||!target} onClick={()=>perform("/requests",{type:"review",requestId:crypto.randomUUID(),sourceId:source,targetId:target})}>この発言のレビューを依頼</button>
    <h3>依頼一覧</h3>{!data.reviews.length&&<p>まだ依頼はありません。</p>}{data.reviews.map(r=><div className={s.reviewRow} key={r.id}>
      <strong>発言 #{log.find(m=>m.id===r.sourceId)?.seq??"…"} → {data.people.find(p=>p.id===r.targetId)?.name}</strong>
      <p>{({pending:"依頼中",completed:"完了",cancelled:"取消"})[r.status]}</p>
      {r.status==="pending"&&<div className={s.actions}><button disabled={locked} onClick={()=>perform("/"+r.id+"/complete",{})}>Mockの返信を生成</button>
        <button disabled={locked} onClick={()=>perform("/"+r.id+"/cancel",{})}>依頼を取り消す</button></div>}
    </div>)}</>:!error&&<p>読み込み中…</p>}
    {error&&<p role="alert" className={s.alert}>{error}</p>}{phase==="unknown"&&<button onClick={()=>perform()}>同じ操作を確認</button>}
    {phase!=="saving"&&<button onClick={()=>{pending.current=null;setPhase("idle");onHistory();setRefresh(n=>n+1);}}>最新の状態を読む</button>}
    <button disabled={phase==="saving"} onClick={close}>閉じる</button>
  </Dialog.Content></Dialog.Portal>;
}
