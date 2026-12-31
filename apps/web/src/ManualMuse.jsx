import React,{useRef,useState} from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Mail } from "lucide-react";
import {confirmDraft,previewDraft,validReply} from "../../../packages/manual-muse/bridge.mjs";
import {importReply} from "./api.mjs";
import s from "./ui.module.css";

export function ManualMuse({room,log,disabled,onImport,paging}) {
  const [open,setOpen]=useState(false);
  return <Dialog.Root open={open} onOpenChange={setOpen}><Dialog.Trigger asChild>
    <button disabled={disabled}><Mail aria-hidden="true" size={18}/>Muse手動ブリッジ</button>
  </Dialog.Trigger>{open&&<BridgeDialog paging={paging} room={room} log={log} onImport={onImport} close={()=>setOpen(false)}/>}</Dialog.Root>;
}
function BridgeDialog({room,log,onImport,close,paging}) {
  const [mode,setMode]=useState("draft"),[to,address]=useState(""),[id,select]=useState("");
  const [reply,paste]=useState(""),[review,setReview]=useState(null),[error,setError]=useState("");
  const [note,setNote]=useState(""),[phase,setPhase]=useState("edit"), busy=useRef(false);
  const locked=phase!=="edit";
  function clear(){address("");select("");paste("");setReview(null);setError("");setNote("");}
  function check(){
    setError("");setNote("");
    try {
      if(mode==="draft")setReview(previewDraft(room.id,log.filter(m=>m.id===id),to));
      else {
        if(!validReply(reply))throw Error("本文を空にせず、2000文字以内で入力してください。不正な制御文字は使えません。");
        setReview(Object.freeze({roomId:room.id,text:reply,requestId:crypto.randomUUID()}));
      }
    }catch(e){setError(e.message);}
  }
  async function confirm(){
    if(busy.current||!review)return;
    busy.current=true;setError("");
    try {
      if(mode==="draft"){
        const href=confirmDraft(review,room.id,log.filter(m=>m.id===id),to,true);
        const a=document.createElement("a");a.href=href;a.rel="noreferrer";a.hidden=true;
        document.body.appendChild(a);
        try{a.click();}finally{a.remove();}
        clear();setNote("メールアプリに下書きの作成を依頼しました。送信は確認していません。");
      } else {
        if(review.roomId!==room.id||review.text!==reply)throw Error("取り込み内容が変わりました。");
        setPhase("saving");
        const result=await importReply(review.roomId,{requestId:review.requestId,text:review.text});
        onImport(result.messages);clear();setPhase("edit");close();
      }
    }catch(e){setPhase(e.unknown?"unknown":"edit");setError(e.message);}
    finally{busy.current=false;}
  }
  return <Dialog.Portal><Dialog.Overlay className={s.overlay}/><Dialog.Content className={s.dialog}
    onEscapeKeyDown={e=>{if(locked)e.preventDefault();}} onInteractOutside={e=>{if(locked)e.preventDefault();}}>
    <Dialog.Title>個人Museの手動ブリッジ</Dialog.Title>
    <Dialog.Description>送信は本人がメールアプリで行います。送信済み・オンライン状態・停止は確認できません。</Dialog.Description>
    {!review&&<div className={s.actions}><button aria-pressed={mode==="draft"} onClick={()=>{clear();setMode("draft");}}>下書き</button>
      <button aria-pressed={mode==="import"} onClick={()=>{clear();setMode("import");}}>返信の取り込み</button></div>}
    {!review && (mode==="draft"?<>
      {paging.canLoadOlder&&<button disabled={paging.loadingOlder} onClick={paging.loadOlder}>以前の発言を読み込む</button>}
      {paging.olderError&&<p role="alert">{paging.olderError}</p>}
      <label>共有する発言<select value={id} onChange={e=>{select(e.target.value);setNote("");setError("");}}><option value="">1件選択してください</option>
        {log.map(m=><option key={m.id} value={m.id}>#{m.seq} {Array.from(m.text).slice(0,28).join("")}</option>)}</select></label>
      <label>Museのメールアドレス<input type="text" inputMode="email" autoComplete="off" spellCheck={false} autoCapitalize="none" value={to} onChange={e=>{address(e.target.value);setNote("");setError("");}}/></label>
    </>:<label>取り込む返信の本文<textarea value={reply} rows={4} onChange={e=>{paste(e.target.value);setError("");}}/></label>)}
    {review&&(mode==="draft"?<><p>共有範囲：選択した発言1件のみ。宛先と全文を確認してください。秘密を含む発言は共有しないでください。</p>
      <dl className={s.bridgePreview}><dt>宛先</dt><dd>{review.to}</dd><dt>件名</dt><dd>{review.subject}</dd><dt>本文</dt><dd>{review.text}</dd></dl></>
      :<><p>「{room.name}」の履歴に貼り付けた本文を保存します。返信元は未確認です。</p><div className={s.bubble}>{review.text}</div></>)}
    {error&&<p role="alert" className={s.alert}>{error}</p>}{note&&<p role="status">{note}</p>}
    <div className={s.actions}><button disabled={locked} onClick={close}>閉じる</button>
      {review&&<button disabled={locked} onClick={()=>{setReview(null);setError("");}}>編集に戻る</button>}
      {!review?<button className={s.primary} onClick={check}>内容を確認</button>:
        <button className={s.primary} disabled={phase==="saving"} onClick={confirm}>{mode==="draft"?"確認して下書きを開く":phase==="saving"?"取り込み中…":phase==="unknown"?"同じ番号で取り込みを確認":"確認して部屋に追加"}</button>}
      {phase==="unknown"&&<button onClick={()=>{onImport(null);close();}}>再試行せず履歴を見る</button>}
    </div></Dialog.Content></Dialog.Portal>;
}
