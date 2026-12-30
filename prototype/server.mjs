import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { route } from "../packages/router/index.mjs";

const members = [
  { id: "human", name: "あなた", kind: "human", roomId: "demo", active: true },
  { id: "muse-mock", name: "Muse (Mock)", kind: "agent", ownerId: "human", roomId: "demo", active: true, role: "設計" },
  { id: "claude-mock", name: "Claude (Mock)", kind: "agent", ownerId: "human", roomId: "demo", active: true, role: "レビュー" },
];
const assets = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/style.css": ["style.css", "text/css; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
};
const headers = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};
function json(res, status, data) {
  res.writeHead(status, { ...headers, "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}
function sameRequest(a, b) {
  return a.text === b.text && JSON.stringify(a.targets) === JSON.stringify(b.targets);
}
export function createDemoServer() {
  const messages = [];
  const requests = new Map();
  return createServer(async (req, res) => {
    // This single-user fixture is local-only, NOT an authentication system.
    const port = req.socket.localPort;
    const host = `127.0.0.1:${port}`;
    const origin = `http://${host}`;
    if (req.headers.host !== host) return json(res, 403, { error: "host_not_allowed" });
    try {
      const path = new URL(req.url, origin).pathname;
      if (req.method === "GET" && assets[path]) {
        const [name, type] = assets[path];
        const data = await readFile(new URL(`./public/${name}`, import.meta.url));
        res.writeHead(200, { ...headers, "Content-Type": type });
        return res.end(data);
      }
      if (req.method === "GET" && path === "/demo/state") {
        return json(res, 200, { members, messages, mock: true });
      }
      if (req.method !== "POST" || path !== "/demo/messages") {
        return json(res, 404, { error: "not_found" });
      }
      if (req.headers.origin !== origin || req.headers["content-type"] !== "application/json") {
        return json(res, 403, { error: "origin_or_content_type_not_allowed" });
      }
      let bytes = 0;
      const chunks = [];
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > 16384) {
          return json(res, 413, { error: "too_large" });
        }
        chunks.push(chunk);
      }
      let input;
      try { input = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
      catch { return json(res, 400, { error: "invalid_json" }); }
      if (!input || typeof input !== "object" || Array.isArray(input) ||
          Object.keys(input).some(k => !["requestId", "text", "targets"].includes(k)) ||
          typeof input.requestId !== "string" || !/^[a-zA-Z0-9-]{1,80}$/.test(input.requestId) ||
          typeof input.text !== "string" || !input.text.trim() || input.text.length > 2000 ||
          !Array.isArray(input.targets) || input.targets.length > 8 ||
          input.targets.some(id => !members.some(m => m.kind === "agent" && m.id === id))) {
        return json(res, 400, { error: "invalid_input" });
      }
      const normalized = { text: input.text.trim(), targets: [...new Set(input.targets)].sort() };
      const prior = requests.get(input.requestId);
      if (prior) {
        if (!sameRequest(prior, normalized)) return json(res, 409, { error: "request_id_conflict" });
        return json(res, 200, { messages, duplicate: true, mock: true });
      }
      if (requests.size >= 300) return json(res, 429, { error: "demo_limit_reached" });

      const jobs = route({ kind: "human_message", targets: normalized.targets, senderId: "human",
        requesterId: "human", roomId: "demo", depth: 0, remaining: 8 }, members);
      const now = new Date().toISOString();
      const humanMessage = { id: randomUUID(), senderId: "human", body: normalized.text, targets: normalized.targets, createdAt: now, kind: "human" };
      messages.push(humanMessage);
      requests.set(input.requestId, normalized);
      for (const job of jobs) {
        if (job.status !== "queued") continue;
        const name = members.find(m => m.id === job.agentId).name;
        messages.push({ id: randomUUID(), senderId: job.agentId,
          body: name.startsWith("Muse") ? "設計担当のテスト応答です。指定された依頼を受け取りました。" : "レビュー担当のテスト応答です。指定された依頼を受け取りました。",
          createdAt: now, kind: "mock", replyTo: humanMessage.id });
      }
      return json(res, 201, { messages, mock: true });
    } catch {
      return json(res, 500, { error: "demo_error" });
    }
  });
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  createDemoServer().listen(4317, "127.0.0.1", () => {
    console.log("YORIAI Mock demo: http://127.0.0.1:4317");
  });
}
