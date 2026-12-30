import { randomUUID } from "node:crypto";
import { createCodexAdapter } from "../../packages/codex-adapter/index.mjs";

export const jobsSchema = `
  CREATE TABLE codex_jobs(
    id TEXT PRIMARY KEY REFERENCES messages(id), roomId TEXT NOT NULL REFERENCES rooms(id),
    agentId TEXT NOT NULL, generation INTEGER NOT NULL,
    threadId TEXT NOT NULL UNIQUE, turnId TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL CHECK(status IN ('awaiting_owner','running','stopping','unknown','completed','failed','cancelled')),
    UNIQUE(roomId,agentId,generation)
  ) STRICT;
  CREATE UNIQUE INDEX pending_codex ON codex_jobs(roomId)
    WHERE status IN ('awaiting_owner','running','stopping');
  CREATE TABLE hub_state(id INTEGER PRIMARY KEY CHECK(id=1), epoch INTEGER NOT NULL) STRICT;
  PRAGMA user_version=2;
`;

export function codexJobs(db, tx, reject, mockOptions) {
  const adapter = createCodexAdapter({mode: "mock", mockOptions});
  const pending = db.prepare("SELECT 1 FROM codex_jobs WHERE roomId=? AND status IN ('awaiting_owner','running','stopping')");
  const lookup = db.prepare(`SELECT j.*, m.text FROM codex_jobs j JOIN messages m
    ON j.id=m.id AND j.roomId=m.roomId WHERE j.roomId=? AND j.id=?`);
  const update = db.prepare("UPDATE codex_jobs SET status=? WHERE id=? AND status IN ('running','stopping')");
  // Monotonic per-job state version so the UI can tell a newer denial/expiry
  // from a delayed older snapshot (status rank alone cannot order two
  // awaiting_owner states). The version is [epoch, sequence]: epoch is
  // persisted in hub_state and incremented once per Hub start, sequence
  // counts state changes within the start. No wall clock is involved, so a
  // restart after a clock rollback — or after a page read hundreds of jobs
  // and pushed the sequence far ahead — still orders every post-restart
  // snapshot (such as a recovered unknown) after any delayed pre-restart
  // one. The increment runs under the single-owner lock taken in openStore
  // before the database is opened, so concurrent starters cannot share an
  // epoch. CREATE IF NOT EXISTS covers databases created before hub_state.
  db.exec(`CREATE TABLE IF NOT EXISTS hub_state(
      id INTEGER PRIMARY KEY CHECK(id=1), epoch INTEGER NOT NULL) STRICT;
    INSERT INTO hub_state VALUES(1,1)
      ON CONFLICT(id) DO UPDATE SET epoch=epoch+1`);
  const epoch = db.prepare("SELECT epoch FROM hub_state WHERE id=1").get().epoch;
  const versions = new Map();
  let sequence = 0;
  function versionFor(id, signature) {
    const seen = versions.get(id);
    if (seen?.signature === signature) return seen.version;
    const version = [epoch, ++sequence];
    versions.set(id, {signature, version});
    return version;
  }

  function finish(job, outcome) {
    tx(() => {
      if (!update.run(outcome.status, job.id).changes || outcome.status !== "completed") return;
      db.prepare(`INSERT INTO messages SELECT ?,MAX(seq)+1,?,?,'mock',?,'[]',?,?
        FROM messages WHERE roomId=?`).run(job.roomId, randomUUID(), job.agentId,
          outcome.text, job.id, new Date().toISOString(), job.roomId);
    });
  }

  return {
    close: adapter.close,
    pending: room => !!pending.get(room),
    enqueue(room, id, agent) {
      if (pending.get(room)) reject(409,"codex_busy");
      // Each job gets a fresh generation, even after an unknown result.
      db.prepare(`INSERT INTO codex_jobs SELECT ?,?,?,coalesce(MAX(generation),0)+1,?,?,'awaiting_owner'
        FROM codex_jobs WHERE roomId=? AND agentId=?`).run(id,room,agent,randomUUID(),randomUUID(),room,agent);
    },
    describe(room, id) {
      const job = lookup.get(room,id);
      if (!job) return undefined;
      const review = job.status === "awaiting_owner" ? adapter.review(job) : undefined;
      const version = versionFor(id, JSON.stringify(
        [job.status, review?.available ?? null, review?.token ?? null, review?.expiresAt ?? null]));
      return {id, status:job.status, agentId:job.agentId, version, ...adapter.probe(), review};
    },
    act(room, id, action, input) {
      if (!input || typeof input !== "object" || Array.isArray(input) ||
          Object.keys(input).length !== (action === "approve" ? 1 : 0) ||
          (action === "approve" && typeof input.token !== "string")) reject(400,"invalid_input");
      const job = lookup.get(room,id) ?? reject(404,"job_not_found");
      if (action === "cancel") {
        if (job.status === "awaiting_owner") {
          db.prepare("UPDATE codex_jobs SET status='cancelled' WHERE id=? AND status='awaiting_owner'").run(id);
          adapter.forget(id);
        } else if (job.status === "running") {
          if (update.run("stopping",id).changes) adapter.interrupt(id);
        } else reject(409,"job_changed");
      } else if (action === "approve") {
        const start = tx(() => {
          if (job.status !== "awaiting_owner" ||
              !db.prepare("UPDATE codex_jobs SET status='running' WHERE id=? AND status='awaiting_owner'").run(id).changes)
            reject(409,"job_changed");
          return adapter.consume(job,input.token) ?? reject(409,"approval_expired");
        });
        if (!start(outcome => finish(job,outcome))) {
          update.run("awaiting_owner",id);
          reject(409,"approval_expired");
        }
      } else reject(400,"invalid_action");
      return this.describe(room,id);
    },
  };
}
