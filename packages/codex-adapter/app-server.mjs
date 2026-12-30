// Codex app-server v2 stable JSONL (no "jsonrpc" field). No executable,
// credentials, network client or runtime selector. Used only with synthetic pipes.
const validId = s => typeof s === "string" && s.length > 0 && s.length <= 256;
const record = v => v !== null && typeof v === "object" && !Array.isArray(v);
const maxBytes = 1024 * 1024, maxLine = 64 * 1024;

// One instance per connector lifetime, one new stream and server thread per job.
// Local job.threadId / turnId are consent-bound slots, not remote IDs.
export function syntheticAppServer({openPeer, onDelta = () => {}}) {
  const threads = new Set();
  return function start(job, finish, allowed) {
    if (typeof allowed !== "function" || !allowed()) throw new Error("not_approved");
    const peer = openPeer();
    let phase = "initialize", thread, turn, pendingStop = false, stopSent = false;
    let terminal, announcedThread, done = false, received = 0, partial = Buffer.alloc(0);
    let itemId, streamed = "", lastText = "";
    function close() {
      if (done) return;
      done = true;
      peer.stdin.destroy();
      peer.stdout.destroy();
      peer.kill();
    }
    function settle(status, text) {
      if (done) return;
      close();
      finish(status ? [{method:"turn/completed", threadId:job.threadId,
        turnId:job.turnId, status, text}] : []);
    }
    function requireOk(condition) {
      if (!condition) throw new Error("unexpected_protocol_state");
    }
    function write(message) {
      peer.stdin.write(JSON.stringify(message) + "\n");
    }
    function interrupt() {
      if (done || terminal || stopSent) return;
      pendingStop = true;
      if (!turn) return;
      stopSent = true;
      write({method:"turn/interrupt", id:4, params:{threadId:thread, turnId:turn}});
    }
    function response(m) {
      requireOk(!("method" in m) && !("error" in m) && record(m.result));
      if (m.id === 4 && stopSent && !stopAck) { stopAck = true; return; }
      requireOk(!terminal);
      if (m.id === 1 && phase === "initialize") {
        requireOk(typeof m.result.userAgent === "string");
        write({method:"initialized"});
        phase = "thread";
        write({method:"thread/start",id:2,params:{ephemeral:true,
          sandbox:"read-only",approvalPolicy:"never"}});
      } else if (m.id === 2 && phase === "thread") {
        thread = m.result.thread?.id;
        requireOk(validId(thread) && (!announcedThread || announcedThread === thread) && !threads.has(thread));
        threads.add(thread);
        // Async handshake can outlive consent or an account-state revision.
        requireOk(!pendingStop && allowed());
        phase = "turn";
        write({method:"turn/start",id:3,params:{threadId:thread,
          input:[{type:"text",text:job.text}]}});
      } else if (m.id === 3 && phase === "turn") {
        turn = m.result.turn?.id;
        requireOk(validId(turn) && m.result.turn.status === "inProgress");
        phase = "stream";
        if (pendingStop) interrupt();
      } else throw new Error("unexpected_response");
    }
    let stopAck = false;
    function notification(m) {
      const p = m.params;
      requireOk(record(p) && typeof m.method === "string");
      if (m.method === "thread/status/changed") {
        requireOk(thread && p.threadId === thread); return;
      }
      requireOk(!terminal);
      if (m.method === "thread/started") {
        requireOk(phase !== "initialize" && !announcedThread && validId(p.thread?.id) && (!thread || thread === p.thread.id));
        announcedThread = p.thread.id;
        return;
      }
      requireOk(phase === "stream" && p.threadId === thread &&
        (m.method === "turn/started" || m.method === "turn/completed" ? p.turn?.id : p.turnId) === turn);
      switch (m.method) {
      case "turn/started":
        requireOk(p.turn.status === "inProgress"); break;
      case "item/started":
        if (p.item?.type === "agentMessage") {
          requireOk(!itemId && validId(p.item.id));
          itemId = p.item.id; streamed = "";
        } else requireOk(p.item?.type === "userMessage");
        break;
      case "item/agentMessage/delta":
        requireOk(itemId && p.itemId === itemId && typeof p.delta === "string");
        streamed += p.delta;
        requireOk(streamed.length <= 2000 && !streamed.includes("\0"));
        onDelta(job.id, p.delta); break;
      case "item/completed":
        if (p.item?.type === "agentMessage") {
          requireOk(itemId && itemId === p.item.id && typeof p.item.text === "string" &&
            p.item.text.length <= 2000 && !p.item.text.includes("\0"));
          lastText = p.item.text; itemId = null;
        } else requireOk(p.item?.type === "userMessage");
        break;
      case "turn/completed":
        requireOk(["completed","interrupted","failed"].includes(p.turn.status) &&
          (p.turn.status !== "completed" || (!itemId && lastText.trim())));
        terminal = {status:p.turn.status, text:lastText};
        // Dedicated child: seal stdin and drain stdout so duplicate/contradictory
        // terminal records in the same or later pipe chunks cannot win a race.
        peer.stdin.end(); break;
      default: throw new Error("unsupported_notification");
      }
    }
    const decode = new TextDecoder("utf-8", {fatal:true});
    peer.stdout.on("data", chunk => {
      if (done) return;
      try {
        received += chunk.length;
        requireOk(received <= maxBytes);
        partial = Buffer.concat([partial,chunk]);
        let end;
        while ((end = partial.indexOf(10)) >= 0) {
          requireOk(end > 0 && end <= maxLine);
          const m = JSON.parse(decode.decode(partial.subarray(0,end)));
          partial = partial.subarray(end + 1);
          requireOk(record(m));
          if ("id" in m) response(m); else notification(m);
        }
        requireOk(partial.length <= maxLine);
      } catch { settle(); }
    });
    for (const source of [peer, peer.stdin, peer.stdout]) source.on("error", () => settle());
    peer.on("close", (code,signal) => {
      if (code !== 0 || signal || partial.length || !terminal) return settle();
      settle(terminal.status, terminal.text);
    });
    try { write({method:"initialize",id:1,params:{clientInfo:{name:"yoriai_fixture",version:"0.0.1"}}}); }
    catch { settle(); }
    return {interrupt, close};
  };
}
