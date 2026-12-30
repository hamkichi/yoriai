import test from "node:test";
import assert from "node:assert/strict";
import { route } from "../packages/router/index.mjs";

const members=[
  {id:"me",roomId:"r",kind:"human",active:true},
  {id:"muse",roomId:"r",kind:"agent",ownerId:"me",active:true},
  {id:"claude",roomId:"r",kind:"agent",ownerId:"me",active:true},
  {id:"guest",roomId:"r",kind:"agent",ownerId:"friend",active:true},
  {id:"other",roomId:"r2",kind:"agent",ownerId:"me",active:true},
  {id:"inactive",roomId:"r",kind:"agent",ownerId:"me",active:false}
];
const base={kind:"human_message",targets:["muse"],senderId:"me",requesterId:"me",roomId:"r",depth:0,remaining:8};
const queued=agentId=>[{agentId,status:"queued"}];
const cases=[
  ["direct",{},queued("muse")],
  ["no mention",{targets:[]},[]],
  ["duplicate",{targets:["muse","muse"]},queued("muse")],
  ["guest approval",{targets:["guest"]},[{agentId:"guest",status:"awaiting_owner"}]],
  ["other room",{targets:["other"]},[]],
  ["inactive",{targets:["inactive"]},[]],
  ["plain AI output",{kind:"agent_message",senderId:"muse"},[]],
  ["authorized handoff",{kind:"agent_handoff",senderId:"muse",targets:["claude"],delegatedTargets:["claude"],depth:1,visited:["muse"]},queued("claude")],
  ["ungranted handoff",{kind:"agent_handoff",senderId:"muse",targets:["claude"],depth:1},[]],
  ["cycle",{kind:"agent_handoff",senderId:"claude",targets:["muse"],delegatedTargets:["muse"],visited:["muse","claude"],depth:2},[]],
  ["depth",{depth:3},[]],
  ["budget",{remaining:1,targets:["muse","claude"]},queued("muse")],
  ["sender type",{senderId:"muse"},[]],
  ["forged requester",{requesterId:"friend"},[]],
  ["invalid depth",{depth:-1},[]],
  ["malformed targets",{targets:"muse"},[]],
  ["zero budget",{remaining:0},[]],
  ["untrusted guest handoff",{kind:"agent_handoff",senderId:"guest",targets:["muse"],delegatedTargets:["muse"]},[]],
];
for(const [name, patch, expected] of cases) test(name,()=>assert.deepEqual(route({...base,...patch},members),expected));
