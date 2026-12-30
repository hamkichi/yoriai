// Deliberately no Cache Storage, IndexedDB, offline outbox, install precache or API handling.
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", event => {
  const request=event.request, url=new URL(request.url);
  if (request.method!=="GET" || request.mode!=="navigate" || url.origin!==self.location.origin || url.pathname!=="/") return;
  event.respondWith(fetch(request).catch(()=>new Response(
    '<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>寄り合い | オフライン</title><h1>Hubに接続できません</h1><p>この端末でHubを起動し、もう一度開いてください。会話はオフライン保存していません。</p><a href="/">もう一度開く</a></html>',
    {status:503,headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","Content-Security-Policy":"default-src 'none'; base-uri 'none'; frame-ancestors 'none'"}})));
});
