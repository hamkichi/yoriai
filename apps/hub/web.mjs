import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const defaultRoot=fileURLToPath(new URL("../../dist/web/",import.meta.url));
const types={html:"text/html; charset=utf-8",js:"text/javascript; charset=utf-8",css:"text/css; charset=utf-8",
  svg:"image/svg+xml",webmanifest:"application/manifest+json"};
const policy="default-src 'none'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
// Read only known build artifacts at startup; never resolve a request path on disk.
export function webFiles(root=defaultRoot) {
  const files=new Map();
  function load(route,path,type) {
    files.set(route,{type:types[type],bytes:readFileSync(join(root,path))});
  }
  let assets;
  try { assets=readdirSync(join(root,"assets"),{withFileTypes:true}); }
  catch(e) { if(e.code==="ENOENT")return files;throw e; }
  load("/","index.html","html");load("/manifest.webmanifest","manifest.webmanifest","webmanifest");load("/icon.svg","icon.svg","svg");load("/sw.js","sw.js","js");
  for(const asset of assets) {
    const m=/^[a-zA-Z0-9_-]+\.(js|css)$/.exec(asset.name);
    if(asset.isFile()&&m)load("/assets/"+asset.name,"assets/"+asset.name,m[1]);
  }
  return files;
}
export function serveWeb(res,file) {
  res.writeHead(200,{"Content-Type":file.type,"Content-Security-Policy":policy,"Cache-Control":"no-store",
    "X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer","Cross-Origin-Resource-Policy":"same-origin"});
  res.end(file.bytes);
}
