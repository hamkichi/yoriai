import { composeBind, prepareDirectory } from "./data-dir.mjs";
import { resolve, join } from "node:path";
import { openStore } from "./store.mjs";
import { createHubServer } from "./http.mjs";

let dir="data/hub", bind="127.0.0.1";
const args=process.argv.slice(2);
while(args.length) {
  const arg=args.shift();
  if(arg==="--data-dir"&&args.length && !args[0].startsWith("-")) dir=args.shift();
  else if(arg==="--compose-listen") bind=composeBind();
  else throw new Error("usage: node apps/hub/main.mjs [--data-dir <dir>] [--compose-listen]");
}
process.umask(0o077);
const root=resolve(dir);
let store;
try {
  prepareDirectory(root);
  store=openStore(join(root,"hub.sqlite"));
} catch(error) {
  console.error(error.message==="hub_already_running"
    ? "Hubはすでに起動しています。同じ保存先では二重起動できません（既存のHubとデータはそのままです）。"
    : "Hubの起動に失敗しました: "+error.message);
  process.exit(1);
}
const server=createHubServer(store);
server.once("error",error=>{
  store.close();
  console.error(error.code==="EADDRINUSE"
    ? "ポート4318は使用中です。別のHubまたはコンテナが起動していないか確認してください。"
    : "Hubの起動に失敗しました。");
  process.exitCode=1;
});
server.listen(4318,bind,()=>console.log("YORIAI Hub (local mock): http://127.0.0.1:4318/"));
let closing=false;
function stop(){
  if(closing)return;
  closing=true;
  server.close(()=>store.close());
  server.closeAllConnections();
}
process.on("SIGINT",stop);
process.on("SIGTERM",stop);
