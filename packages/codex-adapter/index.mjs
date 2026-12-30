import { createMockTurns } from "./mock.mjs";

const maxOutputBytes = 8 * 1024 * 1024;

export class CodexAdapterError extends Error {
  constructor(code, exitCode) {
    super(`Codex: ${code}`);
    this.name = "CodexAdapterError";
    this.code = code;
    this.exitCode = exitCode;
  }
}

function finalMessage(output) {
  let message;
  let completed = false;
  for (const line of output.split("\n")) {
    if (!line.trim()) continue;
    if (completed) throw new CodexAdapterError("UNKNOWN_TURN");
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      throw new CodexAdapterError("INVALID_JSONL");
    }
    if (typeof event?.type !== "string") throw new CodexAdapterError("INVALID_JSONL");
    if (event.type === "turn.completed") {
      completed = true;
      continue;
    }
    if (event.type === "turn.failed" || event.type === "error") {
      throw new CodexAdapterError("TURN_FAILED");
    }
    if (event.type.startsWith("turn.") && event.type !== "turn.started") {
      throw new CodexAdapterError("UNKNOWN_TURN");
    }
    if (event.type !== "item.completed") continue;
    if (typeof event.item?.type !== "string") throw new CodexAdapterError("INVALID_JSONL");
    if (event.item.type === "agent_message") {
      if (typeof event.item.text !== "string") throw new CodexAdapterError("INVALID_JSONL");
      message = event.item.text;
    }
  }
  if (!completed) throw new CodexAdapterError("INCOMPLETE_TURN");
  if (!message?.trim()) throw new CodexAdapterError("NO_MESSAGE");
  return message;
}

export function createCodexAdapter({
  mode = "exec", mockOptions,
  command = "codex", cwd, spawnImpl, timeoutMs = 120_000,
  executionApproved = false, authConfirmed = false, costConfirmed = false,
} = {}) {
  if (mode === "mock") return createMockTurns(mockOptions);
  if (mode !== "exec") throw new TypeError("Invalid adapter mode");
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw new RangeError("Invalid timeoutMs");
  }

  function run(args, input, signal) {
    return new Promise((resolve, reject) => {
      if (typeof cwd !== "string" || !cwd.trim()) return reject(new CodexAdapterError("CWD_REQUIRED"));
      if (signal?.aborted) return reject(new CodexAdapterError("CANCELLED"));
      // Sprint 1c ships no process launcher. Only the injected spike test double remains.
      if (typeof spawnImpl !== "function") return reject(new CodexAdapterError("AUTH_OR_COST_UNKNOWN"));
      let child;
      try {
        child = spawnImpl(command, args, { cwd, shell: false, stdio: ["pipe", "pipe", "ignore"] });
      } catch {
        return reject(new CodexAdapterError("SPAWN_FAILED"));
      }

      const chunks = [];
      let size = 0;
      let done = false;
      let inputFailed = false;
      const cancel = () => stop("CANCELLED");
      const timer = setTimeout(() => stop("TIMEOUT"), timeoutMs);
      function cleanup() {
        done = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
      }
      function stop(code) {
        if (done) return;
        cleanup();
        reject(new CodexAdapterError(code));
        child.kill("SIGKILL");
      }

      child.on("error", () => {
        if (done) return;
        cleanup();
        reject(new CodexAdapterError("SPAWN_FAILED"));
      });
      // A failed CLI can close stdin early. Preserve its exit code on close.
      child.stdin.on("error", () => { inputFailed = true; });
      child.stdout.on("error", () => stop("IO_ERROR"));
      child.stdout.on("data", chunk => {
        if (done) return;
        size += Buffer.byteLength(chunk);
        if (size > maxOutputBytes) return stop("OUTPUT_LIMIT");
        chunks.push(Buffer.from(chunk));
      });
      child.once("close", code => {
        if (done) return;
        cleanup();
        if (code !== 0) return reject(new CodexAdapterError("EXIT", code));
        if (inputFailed) return reject(new CodexAdapterError("IO_ERROR"));
        try {
          resolve(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
        } catch {
          reject(new CodexAdapterError("INVALID_ENCODING"));
        }
      });
      signal?.addEventListener("abort", cancel, { once: true });
      if (signal?.aborted) return cancel();
      child.stdin.end(input);
    });
  }

  return {
    async probe() {
      try {
        const version = (await run(["--version"])).trim();
        return version ? { available: true, version } : { available: false };
      } catch (error) {
        if (!(error instanceof CodexAdapterError)) throw error;
        return { available: false };
      }
    },
    async send({ prompt, signal }) {
      if (executionApproved !== true) throw new CodexAdapterError("EXECUTION_NOT_APPROVED");
      if (authConfirmed !== true || costConfirmed !== true) {
        throw new CodexAdapterError("AUTH_OR_COST_UNKNOWN");
      }
      if (typeof prompt !== "string") throw new TypeError("Expected a string prompt");
      const output = await run(["exec", "--json", "--ephemeral", "-s", "read-only", "-"], prompt, signal);
      return finalMessage(output);
    },
  };
}
