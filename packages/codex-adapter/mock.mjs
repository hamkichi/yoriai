import { createHash, randomUUID } from "node:crypto";

// Synthetic evidence only. No real provider or endpoint can match this fixture.
const fixture = Object.freeze({
  auth: "chatgpt", provider: "mock", endpoint: "mock://local",
  overridesAbsent: true, noAdditionalCost: true, accountRevision: "mock-1",
});

function preflight(readState) {
  let state;
  try { state = readState(); } catch { return null; }
  if (state?.auth !== "chatgpt" || state.provider !== "mock" ||
      state.endpoint !== "mock://local" || state.overridesAbsent !== true ||
      state.noAdditionalCost !== true || typeof state.accountRevision !== "string" ||
      !state.accountRevision.trim()) return null;
  return state.accountRevision;
}

// A transport emits one sealed batch for a dedicated turn. An interrupt ACK
// never resolves the turn. A missing batch is covered by the watchdog.
function simulate({threadId, turnId}, finish) {
  let timer;
  function schedule(status, delay) {
    clearTimeout(timer);
    timer = setTimeout(() => finish([{
      method: "turn/completed", threadId, turnId, status,
      text: "Codex (Mock) が依頼を受け取りました。",
    }]), delay);
  }
  schedule("completed", 3000);
  return {
    interrupt() { schedule("interrupted", 500); },
    close() { clearTimeout(timer); },
  };
}

function result(events, turn) {
  const unknown = {status: "unknown"};
  if (!Array.isArray(events) || events.length !== 1) return unknown;
  const event = events[0];
  if (event?.method !== "turn/completed" || event.threadId !== turn.threadId ||
      event.turnId !== turn.turnId) return unknown;
  if (event.status === "interrupted") return {status: "cancelled"};
  if (event.status === "failed") return {status: "failed"};
  if (event.status !== "completed" || typeof event.text !== "string" ||
      !event.text.trim() || event.text.length > 2000 || event.text.includes("\0")) return unknown;
  return {status: "completed", text: event.text};
}

function binding(job, revision, expiresAt) {
  return createHash("sha256").update(JSON.stringify([
    job.id, job.roomId, job.agentId, job.generation, job.threadId, job.turnId,
    job.text, revision, expiresAt,
  ])).digest("hex");
}

export function createMockTurns({
  readState = () => fixture, now = Date.now, startMock = simulate, timeoutMs = 15000,
} = {}) {
  const offers = new Map(), active = new Map();
  function review(job) {
    const revision = preflight(readState);
    if (!revision) {
      offers.delete(job.id);
      return {available: false};
    }
    const current = offers.get(job.id);
    if (current && current.expiresAt > now() &&
        current.digest === binding(job, revision, current.expiresAt)) return current;
    const expiresAt = now() + 600000;
    const offer = {available: true, token: randomUUID(), expiresAt, digest: binding(job, revision, expiresAt)};
    offers.set(job.id, Object.freeze(offer));
    return offer;
  }

  return {
    probe: () => ({connected: false, billingSafety: "unknown", mode: "mock"}),
    review,
    forget(id) { offers.delete(id); },
    // Called inside the Hub's compare-and-set transaction. Never persist consent.
    consume(job, token) {
      const offer = offers.get(job.id);
      if (!offer || offer.token !== token) return null;
      offers.delete(job.id);
      const revision = preflight(readState);
      if (!revision || offer.expiresAt <= now() ||
          offer.digest !== binding(job, revision, offer.expiresAt)) return null;
      let used = false;
      return (finish) => {
        if (used) return false;
        used = true;
        if (preflight(readState) !== revision || offer.expiresAt <= now() ||
            offer.digest !== binding(job, revision, offer.expiresAt)) return false;
        const turn = Object.freeze({...job});
        let handle;
        function settle(events) {
          if (!active.delete(job.id)) return;
          clearTimeout(timer);
          handle?.close();
          finish(result(events, turn));
        }
        const timer = setTimeout(settle, timeoutMs);
        active.set(job.id, {
          interrupt() {
            try { Promise.resolve(handle.interrupt()).catch(() => settle()); }
            catch { settle(); }
          },
          close() { clearTimeout(timer); handle?.close(); },
        });
        let received = false;
        function receive(events) {
          if (received) return settle();
          received = true;
          queueMicrotask(() => settle(events));
        }
        try { handle = startMock(turn, receive, () =>
          active.has(job.id) && preflight(readState) === revision && offer.expiresAt > now() &&
          offer.digest === binding(job, revision, offer.expiresAt)); }
        catch { settle(); }
        return true;
      };
    },
    interrupt(id) { active.get(id)?.interrupt(); },
    close() {
      for (const run of active.values()) run.close();
      active.clear();
      offers.clear();
    },
  };
}
