import { mkdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { openStore } from "./store.mjs";
import { createHubServer } from "./http.mjs";

let dir="data/hub", bind="127.0.0.1";
const args=process.argv.slice(2);
while(args.length) {
  const arg=args.shift();
  if(arg==="--data-dir"&&args.length && !args[0].startsWith("-")) dir=args.shift();
  else if(arg==="--compose-listen") bind="0.0.0.0"; // ONLY behind compose's fixed host loopback port.
  else throw new Error("usage: node apps/hub/main.mjs [--data-dir <dir>] [--compose-listen]");
}
process.umask(0o077);
const root=resolve(dir);
mkdirSync(root,{recursive:true,mode:0o700});
const store=openStore(join(root,"hub.sqlite")),server=createHubServer(store);
server.once("error",()=>{store.close();console.error("Hubの起動に失敗しました。");process.exitCode=1;});
server.listen(4318,bind,()=>console.log("YORIAI Hub (local mock): http://127.0.0.1:4318/healthz"));
let closing=false;
function stop(){
  if(closing)return;
  closing=true;
  server.close(()=>store.close());
  server.closeAllConnections();
}
process.on("SIGINT",stop);
process.on("SIGTERM",stop);
