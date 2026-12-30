// npm start is the UI entry point; npm run hub remains available for API-only use.
import { webFiles } from "../apps/hub/web.mjs";

try {
  const files = webFiles();
  const html = files.get("/")?.bytes.toString("utf8") ?? "";
  const refs = [...html.matchAll(/\b(?:src|href)=["'](\/assets\/[^"']+)["']/g)].map(match => match[1]);
  if (!refs.some(path => path.endsWith(".js")) || !refs.some(path => path.endsWith(".css")) ||
      !refs.every(path => files.has(path))) throw new Error("incomplete_build");
} catch {
  console.error("画面を読み込めません。リポジトリの直下で npm run build を実行し、成功してから npm start をやり直してください。");
  process.exitCode = 1;
}
