import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { CodexAdapterError, createCodexAdapter } from "../packages/codex-adapter/index.mjs";

const approved = { executionApproved: true, authConfirmed: true, costConfirmed: true };

function mockAdapter(options = approved) {
  const calls = [];
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    kills: [],
    kill(signal) { this.kills.push(signal); },
  });
  const adapter = createCodexAdapter({
    command: "/mock/codex", cwd: "/workspace", ...options,
    spawnImpl(...args) {
      calls.push(args);
      return child;
    },
  });
  return { adapter, child, calls };
}

const message = text => JSON.stringify({
  type: "item.completed", item: { type: "agent_message", text },
});
const failure = code => error => error instanceof CodexAdapterError && error.code === code;

for (const [name, options, code] of [
  ["default settings", {}, "EXECUTION_NOT_APPROVED"],
  ["missing approval", { authConfirmed: true, costConfirmed: true }, "EXECUTION_NOT_APPROVED"],
  ["non-boolean approval", { ...approved, executionApproved: "true" }, "EXECUTION_NOT_APPROVED"],
  ["missing cwd", { ...approved, cwd: undefined }, "CWD_REQUIRED"],
  ["blank cwd", { ...approved, cwd: " " }, "CWD_REQUIRED"],
  ["unknown auth", { ...approved, authConfirmed: undefined }, "AUTH_OR_COST_UNKNOWN"],
  ["unknown cost", { ...approved, costConfirmed: "unknown" }, "AUTH_OR_COST_UNKNOWN"],
]) {
  test(`send rejects ${name} without spawning`, async () => {
    const { adapter, calls } = mockAdapter(options);
    await assert.rejects(adapter.send({ prompt: "hello" }), failure(code));
    assert.equal(calls.length, 0);
  });
}

test("send passes prompt only via stdin and returns the last completed message", async () => {
  const { adapter, child, calls } = mockAdapter();
  const prompt = "日本語\n$(echo hello) ' --help";
  const result = adapter.send({ prompt });
  assert.deepEqual(calls, [[
    "/mock/codex", ["exec", "--json", "--ephemeral", "-s", "read-only", "-"],
    { cwd: "/workspace", shell: false, stdio: ["pipe", "pipe", "ignore"] },
  ]]);
  assert.equal(child.stdin.read().toString(), prompt);
  assert.ok(child.stdin.writableEnded);
  const output = Buffer.from([
    '{"type":"thread.started"}', message("途中"), "", message("最終\n回答"),
    '{"type":"item.completed","item":{"type":"reasoning","text":"ignore"}}',
    '{"type":"turn.completed"}',
  ].join("\r\n"));
  const split = output.indexOf("最") + 1;
  child.stdout.write(output.subarray(0, split));
  child.stdout.end(output.subarray(split));
  child.emit("close", 0);
  assert.equal(await result, "最終\n回答");
});

test("nonzero exit takes precedence over partial output and stdin errors", async () => {
  const { adapter, child } = mockAdapter();
  const result = adapter.send({ prompt: "hello" });
  child.stdin.emit("error", new Error("EPIPE"));
  child.stdout.end(message("partial"));
  child.emit("close", 7);
  await assert.rejects(result, error => failure("EXIT")(error) && error.exitCode === 7);
});

for (const [output, code] of [
  [message("partial") + "\n{broken", "INVALID_JSONL"],
  [message(42), "INVALID_JSONL"],
  ['{"type":"turn.completed"}', "NO_MESSAGE"],
  [message("partial") + '\n{"type":"turn.failed"}', "TURN_FAILED"],
  [Buffer.from([0xff]), "INVALID_ENCODING"],
  [Buffer.alloc(8 * 1024 * 1024 + 1), "OUTPUT_LIMIT"],
]) {
  test(`rejects invalid output with ${code}`, async () => {
    const { adapter, child } = mockAdapter();
    const result = adapter.send({ prompt: "hello" });
    child.stdout.end(output);
    child.emit("close", 0);
    await assert.rejects(result, failure(code));
  });
}

const completed = '{"type":"turn.completed"}';
for (const [name, events, code] of [
  ["missing terminal", [], "INCOMPLETE_TURN"],
  ["duplicate terminal", [completed, completed], "UNKNOWN_TURN"],
  ["late message", [completed, message("late")], "UNKNOWN_TURN"],
  ["late failure", [completed, '{"type":"turn.failed"}'], "UNKNOWN_TURN"],
  ["late metadata", [completed, '{"type":"thread.started"}'], "UNKNOWN_TURN"],
  ["unknown terminal", ['{"type":"turn.cancelled"}', completed], "UNKNOWN_TURN"],
  ["failure before completion", ['{"type":"turn.failed"}', completed], "TURN_FAILED"],
  ["error before completion", ['{"type":"error"}', completed], "TURN_FAILED"],
]) {
  test(`rejects ${name} without retrying`, async () => {
    const { adapter, child, calls } = mockAdapter();
    const result = adapter.send({ prompt: "hello" });
    child.stdout.end([message("partial"), ...events].join("\n"));
    child.emit("close", 0);
    await assert.rejects(result, failure(code));
    assert.equal(calls.length, 1);
  });
}

test("timeout kills an unresponsive process", async () => {
  const { adapter, child } = mockAdapter({ ...approved, timeoutMs: 10 });
  await assert.rejects(adapter.send({ prompt: "hello" }), failure("TIMEOUT"));
  assert.deepEqual(child.kills, ["SIGKILL"]);
});

test("abort kills once and ignores a late close", async () => {
  const { adapter, child } = mockAdapter();
  const controller = new AbortController();
  const result = adapter.send({ prompt: "hello", signal: controller.signal });
  controller.abort();
  child.emit("close", null);
  await assert.rejects(result, failure("CANCELLED"));
  assert.deepEqual(child.kills, ["SIGKILL"]);
});

test("pre-aborted send never spawns", async () => {
  const { adapter, calls } = mockAdapter();
  await assert.rejects(adapter.send({ prompt: "hi", signal: AbortSignal.abort() }), failure("CANCELLED"));
  assert.equal(calls.length, 0);
});

test("probe returns CLI version", async () => {
  const { adapter, child, calls } = mockAdapter({});
  const result = adapter.probe();
  assert.deepEqual(calls[0][1], ["--version"]);
  child.stdout.end("codex-cli 1.2.3\n");
  child.emit("close", 0);
  assert.deepEqual(await result, { available: true, version: "codex-cli 1.2.3" });
});

test("probe reports missing executable as unavailable", async () => {
  const { adapter, child } = mockAdapter();
  const result = adapter.probe();
  child.emit("error", new Error("ENOENT"));
  child.emit("close", -2);
  assert.deepEqual(await result, { available: false });
});
