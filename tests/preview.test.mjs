import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

test("preview preflight asks for a build, rejects incomplete assets and never opens a DB",()=>{
  const dir=mkdtempSync(join(tmpdir(),"yoriai-preview-check-"));
  try {
    for(const path of ["scripts/check-preview.mjs","apps/hub/web.mjs",...["sw.js","manifest.webmanifest","icon.svg"].map(p=>"apps/web/public/"+p)]){
      const to=join(dir,path);
      mkdirSync(join(to,".."),{recursive:true});
      copyFileSync(fileURLToPath(new URL("../"+path,import.meta.url)),to);
    }
    const run=()=>spawnSync(process.execPath,["scripts/check-preview.mjs"],{cwd:dir,encoding:"utf8"});
    function invalid(){
      const result=run();assert.equal(result.status,1);assert.match(result.stderr,/npm run build/);
      assert.equal(existsSync(join(dir,"data")),false);
    }
    invalid();
    const root=join(dir,"dist/web");
    mkdirSync(join(root,"assets"),{recursive:true});invalid();
    for(const path of ["sw.js","manifest.webmanifest","icon.svg","assets/demo.js"])writeFileSync(join(root,path),"fixture");
    writeFileSync(join(root,"index.html"),'<script src="/assets/demo.js"></script><link rel="stylesheet" href="/assets/demo.css">');
    invalid();
    writeFileSync(join(root,"assets/demo.css"),"body{}");
    invalid();
    const publicAsset=p=>join(dir,"apps/web/public",p);
    for(const p of ["sw.js","manifest.webmanifest","icon.svg"])copyFileSync(publicAsset(p),join(root,p));
    assert.equal(run().status,0);
    for(const p of ["sw.js","manifest.webmanifest","icon.svg"]) {
      for(const body of ["","not the matching source"]) {writeFileSync(join(root,p),body);invalid();}
      copyFileSync(publicAsset(p),join(root,p));
    }
    assert.equal(run().status,0);
    assert.equal(existsSync(join(dir,"data")),false);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
