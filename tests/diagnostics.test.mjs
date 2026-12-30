import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { diagnoseSynthetic } from "../packages/codex-adapter/diagnostics.mjs";

const fixture = Object.freeze({
  kind:"yoriai-synthetic", observation:"consistent", schema:"fixture-v1", protocol:"fixture-v1",
  auth:"chatgpt", provider:"openai", endpoint:"https://fixture.invalid/codex", profile:"fixture-isolated",
  argv:"no-overrides", environment:"no-overrides", configLayers:"no-overrides", managedRequirements:"compatible",
  externalTools:"none", mcp:"none", shell:"disabled", web:"disabled", creditSpend:"blocked",
  autoReload:"off", nextTurnCost:"no-charge-proven",
});
const run = change => diagnoseSynthetic(JSON.stringify({...fixture,...change}));

test("default UI model is not a real diagnosis or a grant", () => {
  assert.equal(diagnoseSynthetic().state,"notRun");
  assert.match(diagnoseSynthetic().message,/未診断.*料金条件未確認.*送信していません/);
  const complete = run({});
  assert.equal(complete.state,"awaitingOwner");
  assert.equal(complete.maySend,false);
  assert.match(complete.message,/所有者確認待ち.*合成例/);
  assert.doesNotMatch(complete.message,/認証済み|無料|無課金/);
});

const cases = [
  ["unknown auth despite auth-required flag",{auth:undefined,requiresOpenaiAuth:true},"unknown"],
  ["wrong auth",{auth:"api-key"},"mismatch"],
  ["only rate limits",{nextTurnCost:undefined,rateLimitRemaining:100},"unknown"],
  ["auto-reload off does not block existing credits",{creditSpend:"unknown"},"unknown"],
  ["credit spending allowed",{creditSpend:"possible"},"mismatch"],
  ["auto-reload unknown",{autoReload:"unknown"},"unknown"],
  ["auto-reload on",{autoReload:"on"},"mismatch"],
  ["known nonzero price",{nextTurnCost:"chargeable"},"mismatch"],
  ["different provider",{provider:"fixture-other"},"mismatch"],
  ["provider name alone",{endpoint:undefined},"unknown"],
  ["endpoint differs",{endpoint:"https://elsewhere.invalid/"},"mismatch"],
  ["profile differs",{profile:"other"},"mismatch"],
  ["argv override",{argv:"override"},"mismatch"],
  ["env override",{environment:"override"},"mismatch"],
  ["config override",{configLayers:"override"},"mismatch"],
  ["unresolved managed requirements",{managedRequirements:null},"unknown"],
  ["approval never does not disable tools",{externalTools:undefined,approvalPolicy:"never"},"unknown"],
  ["MCP enabled",{mcp:"enabled",approvalPolicy:"never"},"mismatch"],
  ["shell enabled",{shell:"enabled"},"mismatch"],["web enabled",{web:"enabled"},"mismatch"],
  ["version drift",{protocol:"fixture-v2"},"mismatch"],["schema unknown",{schema:"unknown"},"unknown"],
  ["server request",{observation:"unknown-server-request"},"unknown"],
  ["disconnected",{observation:"disconnected"},"unknown"],["contradictory observations",{observation:"conflict"},"unknown"],
  ["contradictory auth hints",{requiresOpenaiAuth:false},"unknown"],
  ["unrecognized evidence",{futureField:"not-evidence"},"unknown"],
];
for (const [name,change,state] of cases) test(name, () => {
  const r=run(change);
  assert.equal(r.state,state); assert.equal(r.maySend,false); assert.match(r.message,/送信していません/);
});
test("no partial fixture can advance; no raw evidence leaves the evaluator", () => {
  for (const field of Object.keys(fixture)) assert.equal(run({[field]:undefined}).state,"unknown",field);
  for (const field of ["creditSpend","autoReload","nextTurnCost"]) {
    assert.match(run({[field]:undefined}).message,/料金条件未確認/);
  }
  for (const input of [null,{},42,"[]","null","{}","bad json"," ".repeat(4097)]) {
    assert.equal(diagnoseSynthetic(input).state,"unknown");
  }
  const r=run({endpoint:"sensitive-synthetic-marker"});
  assert.deepEqual(Object.keys(r).sort(),["maySend","message","state"]);
  assert.ok(!JSON.stringify(r).includes("sensitive-synthetic-marker"));
});

const serialized = JSON.stringify(fixture);
const duplicates = [
  '{"creditSpend":"possible",'+serialized.slice(1),
  serialized.slice(0,-1)+',"creditSpend":"possible"}',
  '{"creditSpend":"blocked",'+serialized.slice(1),
  '{"credit\\u0053pend":"possible",'+serialized.slice(1),
  serialized.slice(0,-1)+',"credit\\u0053pend":"blocked"}',
  '{"observation":"disconnected",'+serialized.slice(1),
];
test("duplicate decoded names are unknown, regardless of order or value", () => {
  for (const input of duplicates) {
    assert.equal(diagnoseSynthetic(input).state,"unknown");
    assert.equal(diagnoseSynthetic(input).maySend,false);
  }
});
test("valid JSON spacing, escaped names and quoted punctuation are not duplicates", () => {
  const escaped=JSON.stringify({...fixture,approvalPolicy:'demo:"\\":,'},null,2)
    .replace('"creditSpend"', '"credit\\u0053pend"');
  assert.equal(diagnoseSynthetic(escaped).state,"awaitingOwner");
});

test("diagnostic entry point performs no I/O or retry, even on a complete fixture", () => {
  // Use the shipped pure function in a fresh realm: there is no module loader, transport or Hub.
  // Probes would count a process/network/transport/scheduler call even if code swallowed its error.
  const source=readFileSync(new URL("../packages/codex-adapter/diagnostics.mjs",import.meta.url),"utf8");
  const calls={spawn:0,start:0,retry:0};
  const trap=key=>()=>{ calls[key]++; throw Error("I/O not allowed"); };
  const box=vm.createContext({
    spawn:trap("spawn"), exec:trap("spawn"), require:trap("spawn"), process:new Proxy({}, {get:trap("spawn")}),
    fetch:trap("start"), WebSocket:trap("start"), send:trap("start"), turnStart:trap("start"),
    setTimeout:trap("retry"), setInterval:trap("retry"), queueMicrotask:trap("retry"),
  },{codeGeneration:{strings:false,wasm:false}});
  const fn=vm.runInContext(source.replace("export function diagnoseSynthetic","function diagnoseSynthetic")+"\ndiagnoseSynthetic",box);
  for (const input of [undefined,JSON.stringify(fixture),...duplicates,...cases.map(([,change])=>JSON.stringify({...fixture,...change}))]) {
    assert.equal(fn(input).maySend,false);
    assert.deepEqual(calls,{spawn:0,start:0,retry:0});
  }
});
