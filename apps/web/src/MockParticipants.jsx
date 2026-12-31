import React,{useEffect,useRef,useState} from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { UserPlus } from "lucide-react";
import { request } from "./api.mjs";
import s from "./ui.module.css";

export function MockParticipants({room,disabled,onMembers}) {
  const [open,setOpen]=useState(false);
  return <Dialog.Root open={open} onOpenChange={setOpen}><Dialog.Trigger asChild>
    <button disabled={disabled}><UserPlus size={18} aria-hidden="true"/>Mockを追加</button>
  </Dialog.Trigger>{open&&<Roster room={room} onMembers={onMembers} close={()=>setOpen(false)}/>}</Dialog.Root>;
}

function Roster({room,onMembers,close}) {
  const url="/api/rooms/"+room.id+"/mock-participants";
  const [choices,setChoices]=useState([]),[phase,setPhase]=useState("loading");
  const [status,setStatus]=useState(""),[error,setError]=useState(""),[revision,refresh]=useState(0);
  const saving=useRef(false),pending=useRef(null);
  useEffect(()=>{
    const ctrl=new AbortController();
    setError("");setPhase("loading");
    request(url,null,ctrl.signal).then(data=>{
      if(!ctrl.signal.aborted){setChoices(data.candidates);onMembers(data.members);setPhase("ready");}
    }).catch(e=>{if(!ctrl.signal.aborted){setError(e.message);setPhase("readError");}});
    return ()=>{ctrl.abort();pending.current?.abort();};
  },[url,revision,onMembers]);
  async function join(c) {
    if(phase!=="ready"||saving.current||c.joined)return;
    saving.current=true;setPhase("saving");setStatus("");setError("");
    const ctrl=new AbortController();pending.current=ctrl;
    try{
      const out=await request(url,{candidateId:c.id},ctrl.signal);
      if(ctrl.signal.aborted)return;
      setChoices(out.candidates);onMembers(out.members);setPhase("ready");
      setStatus(c.name+(out.duplicate?" はすでに参加しています。":" が参加しました。"));
    }catch(e){
      if(ctrl.signal.aborted)return;
      setError(e.unknown?"追加結果は未確定です。再送せず、参加状況を読み直してください。":e.message);
      setPhase(e.unknown?"readError":"ready");
    }finally{saving.current=false;}
  }
  return <Dialog.Portal><Dialog.Overlay className={s.overlay}/><Dialog.Content className={s.dialog}
    onEscapeKeyDown={e=>{if(phase==="saving")e.preventDefault();}}
    onInteractOutside={e=>{if(phase==="saving")e.preventDefault();}}>
    <Dialog.Title>Mockを部屋に追加</Dialog.Title>
    <Dialog.Description>「{room.name}」だけの模擬参加者です。アカウントの招待・外部への送信はありません。個人Museのメール下書きとも別です。</Dialog.Description>
    {choices.map(c=><div className={s.guestRow} key={c.id}><strong>{c.name}</strong>
      {c.joined?<span>参加済み</span>:<button disabled={phase!=="ready"} aria-label={c.name+"を追加"} onClick={()=>join(c)}>追加</button>}</div>)}
    <p role="status">{phase==="loading"?"参加状況を確認しています…":phase==="saving"?"追加しています…":status}</p>
    {error&&<p role="alert">{error}</p>}
    <div className={s.actions}>{phase==="readError"&&<button onClick={()=>refresh(n=>n+1)}>参加状況を読み直す</button>}
      <button disabled={phase==="saving"} onClick={close}>閉じる</button></div>
  </Dialog.Content></Dialog.Portal>;
}
