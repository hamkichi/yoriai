// npm start is the UI entry point; npm run hub remains available for API-only use.
import { readFileSync } from "node:fs";
import { webFiles } from "../apps/hub/web.mjs";

try {
  const files = webFiles();
  // Vite copies these public files byte-for-byte. Reject an empty, stale or
  // truncated copy; do not evaluate service-worker JavaScript on the host.
  for (const asset of ["manifest.webmanifest","icon.svg","sw.js"]) {
    const source = readFileSync(new URL("../apps/web/public/"+asset,import.meta.url));
    if (!source.length || !files.get("/"+asset)?.bytes.equals(source)) throw new Error("incomplete_build");
  }
  const html = files.get("/")?.bytes.toString("utf8") ?? "";
  const refs = [...html.matchAll(/\b(?:src|href)=["'](\/assets\/[^"']+)["']/g)].map(match => match[1]);
  if (!refs.some(path => path.endsWith(".js")) || !refs.some(path => path.endsWith(".css")) ||
      !refs.every(path => files.has(path))) throw new Error("incomplete_build");
} catch {
  console.error("画面を読み込めません。リポジトリの直下で npm run build を実行し、成功してから npm start をやり直してください。");
  process.exitCode = 1;
}
