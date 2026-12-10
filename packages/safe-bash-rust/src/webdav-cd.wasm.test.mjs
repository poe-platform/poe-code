import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) for (const readOnly of [false,true]) {
  test(`${runtime} WebDAV cd uses metadata only${readOnly ? " through readonly" : ""}`, {skip:!WebAssembly.Suspending}, async () => {
    const {Shell}=await import("@poe-platform/safe-bash");
    const {createWebDavFuseFileSystem}=await import("@poe-code/safe-fs/fs/webdav");
    const {createReadOnlyFuseFileSystem}=await import("@poe-code/safe-fs/fs/readonly");
    const requests=[];
    const backing=createWebDavFuseFileSystem({baseUrl:"https://example.test/dav/",fetch:async(url,init)=>{
      const path = new URL(url).pathname;
      requests.push([init.method,new Headers(init.headers).get("Depth"),path]);
      return new Response('<d:multistatus xmlns:d="DAV:"><d:response><d:href>' + path + '</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>',{status:207,headers:{"Content-Type":"application/xml"}});
    }});
    const fs=readOnly ? createReadOnlyFuseFileSystem(backing) : backing;
    const shell=runtime === "TypeScript" ? new Shell({fs: fs,cwd:"/"}) : new RustWasmBash({fs,cwd:"/",forceNative:true});
    try {
      const result=await shell.exec("cd /folder; pwd");
      assert.deepEqual([result.stdout,result.stderr,result.exitCode],["/folder\n","",0]);
      assert.ok(requests.some(([, , path]) => path === "/dav/folder"));
      for(const [method, depth, path] of requests) {
        assert.deepEqual([method, depth], ["PROPFIND", "0"]);
        assert.ok(path === "/dav/" || path === "/dav/folder", path);
      }
      if(runtime === "Rust") assert.equal(shell._companion,null);
    } finally {await shell.dispose();}
  });
}
