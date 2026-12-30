import { existsSync, lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";
export function prepareDirectory(root) {
  mkdirSync(root,{recursive:true,mode:0o700});
  function check(path, directory) {
    const stat=lstatSync(path);
    if (!(directory?stat.isDirectory():stat.isFile()) || (process.platform!=="win32" &&
      ((stat.mode & 0o077)!==0 || stat.uid!==process.getuid()))) {
      throw new Error("Hub専用の保存先を使い、所有者とアクセス権を確認してください。");
    }
  }
  check(root,true);
  for(const suffix of ["","-wal","-shm","-journal",".lock.sqlite",".lock.sqlite-journal"]) {
    const path=join(root,"hub.sqlite"+suffix);
    // lstat also catches dangling links; skip only a genuinely absent entry.
    try{check(path,false);}catch(e){if(e.code!=="ENOENT")throw e;}
  }
}
export function composeBind() {
  if(!existsSync("/etc/yoriai-container"))throw new Error("--compose-listen は専用コンテナでのみ利用できます。");
  return "0.0.0.0";
}
