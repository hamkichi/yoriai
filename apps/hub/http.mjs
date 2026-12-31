import { createServer } from "node:http";
import { HubError } from "./store.mjs";

import { serveWeb, webFiles } from "./web.mjs";

const MAX_BYTES=16384;
const headers={"Cache-Control":"no-store","X-Content-Type-Options":"nosniff",
  "Referrer-Policy":"no-referrer","Content-Security-Policy":"default-src 'none'; frame-ancestors 'none'",
  "Cross-Origin-Resource-Policy":"same-origin","Content-Type":"application/json; charset=utf-8"};
function json(res,status,data) { res.writeHead(status,headers); res.end(JSON.stringify(data)); }
async function body(req) {
  if(req.headers["content-type"]!=="application/json") throw new HubError(415,"json_required");
  if(Number(req.headers["content-length"])>MAX_BYTES) {req.resume();throw new HubError(413,"too_large");}
  // Drain, but never retain more than MAX_BYTES; discard excess as received.
  const bytes=await new Promise((resolve,reject)=>{
    const chunks=[]; let length=0;
    req.on("data",chunk=>{
      length+=chunk.length;
      if(length>MAX_BYTES) {chunks.length=0; reject(new HubError(413,"too_large"));return;}
      chunks.push(chunk);
    });
    req.once("end",()=>{if(length<=MAX_BYTES)resolve(Buffer.concat(chunks));});
    req.once("error",reject);
  });
  try { return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes)); }
  catch { throw new HubError(400,"invalid_json"); }
}
function page(query) {
  for(const key of query.keys()) {
    if(!["after","limit"].includes(key)||query.getAll(key).length!==1) throw new HubError(400,"invalid_page");
  }
  const a=query.get("after")??"0",l=query.get("limit")??"50";
  if(!/^\d{1,16}$/.test(a)||!/^\d{1,3}$/.test(l)) throw new HubError(400,"invalid_page");
  return [Number(a),Number(l)];
}
function windowPage(query, defaultLimit, maxLimit) {
  for(const k of query.keys()) if(!["before","limit"].includes(k)||query.getAll(k).length!==1)
    throw new HubError(400,"invalid_page");
  const before=query.get("before"), raw=query.get("limit");
  if(before!==null && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(before))
    throw new HubError(400,"invalid_page");
  if(raw!==null && !/^[1-9][0-9]{0,2}$/.test(raw))throw new HubError(400,"invalid_page");
  const limit=raw===null?defaultLimit:Number(raw);
  if(limit>maxLimit)throw new HubError(400,"invalid_page");
  return [before,limit];
}
export function createHubServer(store, options={}) {
  const files=webFiles(options.webRoot);
  return createServer({requestTimeout:10_000,headersTimeout:5_000,maxHeaderSize:8192},async(req,res)=>{
    try {
      const host=req.headers.host,port=req.socket.localPort;
      if(!["127.0.0.1:"+port,"localhost:"+port].includes(host)) throw new HubError(403,"host_not_allowed");
      const origin="http://"+host;
      if(req.headers["sec-fetch-site"]==="cross-site" ||
         (req.headers.origin!==undefined && req.headers.origin!==origin) ||
         (req.method==="POST" && req.headers.origin!==origin)) throw new HubError(403,"origin_not_allowed");
      if(!req.url?.startsWith("/")||req.url.startsWith("//")||req.url.includes("\\")) throw new HubError(400,"invalid_path");
      const url=new URL(req.url,origin), path=url.pathname, post=req.method==="POST", get=req.method==="GET";
      if(!post&&!get) throw new HubError(405,"method_not_allowed");
      if(get && files.has(req.url)) return serveWeb(res,files.get(req.url));
      if(get && path==="/healthz" && !url.search) return json(res,200,{ok:true,mode:"mock-local"});
      if(path==="/api/rooms" && !url.search) {
        if(get) return json(res,200,{rooms:store.rooms()});
        const out=store.createRoom(await body(req));
        return json(res,out.duplicate?200:201,out);
      }
      const board=/^\/api\/rooms\/([0-9a-f-]{36})\/review-board(?:\/(labels|requests)|\/([0-9a-f-]{36})\/(complete|cancel))?$/.exec(path);
      if(board) {
        const [,room,op,id,action]=board;
        if(get&&!op&&!id)return json(res,200,store.reviews.get(room,...windowPage(url.searchParams,20,50)));
        if(url.search)throw new HubError(400,"invalid_page");
        if(post&&op==="labels")return json(res,200,store.reviews.setLabel(room,await body(req)));
        if(post&&op==="requests"){const out=store.reviews.create(room,await body(req));return json(res,out.duplicate?200:201,out);}
        if(post&&id)return json(res,200,store.reviews.act(room,id,action,await body(req)));
        throw new HubError(405,"method_not_allowed");
      }
      const job=/^\/api\/rooms\/([0-9a-f-]{36})\/jobs\/([0-9a-f-]{36})\/(approve|cancel)$/.exec(path);
      if(job && post && !url.search) return json(res,200,{job:store.act(job[1],job[2],job[3],await body(req))});
      const route=/^\/api\/rooms\/([0-9a-f-]{36})\/(members|messages|manual-imports|history-window|mock-participants)$/.exec(path);
      if(!route) throw new HubError(404,"not_found");
      const [,id,resource]=route;
      if(resource==="mock-participants" && !url.search) {
        if(get)return json(res,200,store.roster(id));
        const out=store.joinMock(id,await body(req));return json(res,out.duplicate?200:201,out);
      }
      if(resource==="members" && get && (!url.search || url.search==="?include=codex")) {
        const members=store.members(id);
        // Older clients cannot approve asynchronous jobs.
        return json(res,200,{members:url.search ? members : members.filter(m=>m.role!=="codex")});
      }
      if(resource==="history-window" && get) return json(res,200,store.historyWindow(id,...windowPage(url.searchParams,50,100)));
      if(resource==="messages" && get) return json(res,200,store.history(id,...page(url.searchParams)));
      if(resource==="manual-imports" && post && !url.search) {
        const out=store.importReply(id,await body(req)); return json(res,out.duplicate?200:201,out);
      }
      if(resource==="messages" && post && !url.search) {
        const out=store.send(id,await body(req)); return json(res,out.duplicate?200:201,out);
      }
      throw new HubError(400,"invalid_request");
    } catch(error) {
      if(res.destroyed||res.headersSent)return;
      json(res,error instanceof HubError?error.status:500,{error:error instanceof HubError?error.code:"hub_error"});
    }
  });
}
