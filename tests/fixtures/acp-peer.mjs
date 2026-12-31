// Fixed local test double. No provider executable, credential access or network.
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
const scenario=process.argv[2];
const grok=process.argv[3]==="grok-acp-fixture";
const sid=scenario==="repeat-session"?"reused-session":randomUUID();
const out=x=>process.stdout.write(JSON.stringify({jsonrpc:"2.0",...x})+"\n");
const respond=(id,result)=>out({id,result});
const end=why=>respond(3,{stopReason:why});
const update=(value,sessionId=sid)=>out({method:"session/update",params:{sessionId,update:{
  sessionUpdate:"agent_message_chunk",content:{type:"text",text:value}
}}});
const check=b=>{if(!b)throw new Error("fixture_contract");};
let phase="init";
for await (const line of createInterface({input:process.stdin,crlfDelay:Infinity})) {
  const m=JSON.parse(line);check(m.jsonrpc==="2.0");
  if(phase==="init"){
    check(m.method==="initialize" && m.id===1 && m.params.protocolVersion===1 &&
      Object.keys(m.params.clientCapabilities).length===0);
    const cached={id:"cached_token",name:"Synthetic session"}, key={id:"xai.api_key",name:"Synthetic key"};
    const authMethods=!grok || scenario==="empty-auth"?[]:scenario==="key-only"?[key]:
      scenario==="unknown-auth"?[cached,{id:"other",name:"Unknown"}]:
      scenario==="duplicate-auth"?[cached,cached]:scenario==="extra-field"?[{...cached,unsafe:"fixture"}]:
      scenario==="cached-only"?[cached]:[key,cached];
    phase=grok?"auth":"new";
    respond(1,{protocolVersion:scenario==="bad-version"?2:1,agentCapabilities:{},authMethods});
  }else if(phase==="auth"){
    check(m.id===4 && m.method==="authenticate" && JSON.stringify(m.params)===
      JSON.stringify({methodId:"cached_token",_meta:{headless:true}}));
    phase="new";
    if(scenario==="auth-error")out({id:4,error:{code:-32000,message:"Synthetic auth failed"}});
    else if(scenario==="wrong-auth-id")respond(2,{});
    else if(scenario==="interactive-auth")respond(4,{url:"synthetic-only"});
    else respond(4,{});
  }else if(phase==="new"){
    check(m.method==="session/new" && m.id===2 && m.params.cwd==="/synthetic-room" && m.params.mcpServers.length===0);
    phase="prompt";respond(2,{sessionId:sid});
  }else if(phase==="prompt"){
    check(m.method==="session/prompt" && m.id===3 && m.params.sessionId===sid &&
      m.params.prompt.length===1 && m.params.prompt[0].type==="text" &&
      ["合成テスト：青","合成テスト：緑"].includes(m.params.prompt[0].text));
    phase="done";
    if(scenario==="disconnect")process.exit(0);
    else if(scenario==="malformed")process.stdout.write("{\n");
    else if(scenario==="invalid-utf8")process.stdout.write(Buffer.from([255,10]));
    else if(scenario==="too-large")process.stdout.write("x".repeat(16385));
    else if(scenario==="too-much-text")update("あ".repeat(1400));
    else if(scenario==="other-session")update("別の部屋",sid+"-other");
    else if(scenario==="unknown-notification")out({method:"_fixture/unrecognized",params:{sessionId:sid}});
    else if(scenario==="split-utf8"){
      const b=Buffer.from(JSON.stringify({jsonrpc:"2.0",method:"session/update",params:{sessionId:sid,
        update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text:"藍"}}}})+"\n");
      const pos=b.indexOf(Buffer.from("藍"))+1;
      process.stdout.write(b.subarray(0,pos));await new Promise(r=>setTimeout(r,8));
      process.stdout.write(b.subarray(pos));end("end_turn");
    }
    else if(scenario==="no-text")end("end_turn");
    else if(scenario==="unknown-stop")end("max_tokens");
    else if(scenario==="unasked-cancel")end("cancelled");
    else if(scenario==="timeout"){ /* hold the pipe open */ }
    else if(scenario==="permission" || scenario==="filesystem"){
      phase=scenario;
      if(scenario==="permission")out({id:"permission-1",method:"session/request_permission",params:{
        sessionId:sid,toolCall:{toolCallId:"mock-tool",title:"fixture"},
        options:[{optionId:"would-allow",name:"Allow",kind:"allow_once"}]}});
      else out({id:"fs-1",method:"fs/read_text_file",params:{sessionId:sid,path:"/synthetic-room/example"}});
    }else{
      update(m.params.prompt[0].text);
      if(scenario==="hold" || scenario==="race" || scenario==="late-cancel")phase="await-cancel";
      else if(scenario==="wrong-id")respond(99,{stopReason:"end_turn"});
      else{
        update("／完了");end("end_turn");
        if(scenario==="duplicate-end")end("end_turn");
        if(scenario==="post-terminal")update("不正な追加");
        if(scenario==="partial-tail")process.stdout.write("{");
        if(scenario==="nonzero-exit")process.exitCode=9;
      }
    }
  }else if(phase==="permission" || phase==="filesystem"){
    if(phase==="permission")check(m.id==="permission-1" && m.result?.outcome?.outcome==="cancelled" && !m.result.outcome.optionId);
    else check(m.id==="fs-1" && m.error?.code===-32601 && !m.result);
    phase="done";end("refusal");
  }else if(phase==="await-cancel"){
    check(!("id" in m) && m.method==="session/cancel" && m.params.sessionId===sid);
    phase="done";
    if(scenario==="late-cancel")await new Promise(r=>setTimeout(r,300));
    if(scenario!=="late-cancel")update("／停止前");
    end(scenario==="race"?"end_turn":"cancelled");
  }else throw new Error("unexpected_input");
}
