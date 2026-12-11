import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test, { afterEach, beforeEach, mock } from "node:test";
import { defaultStorageCacheBytes, PagedStorage } from "@poe-code/safe-fs/storage";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, type ByteSource } from "safe-bash-contracts";
import { createSqlite3Command } from "./index.js";

const encoder = new TextEncoder();
beforeEach(() => {
  const allocate = PagedStorage.prototype.allocate;
  mock.method(PagedStorage.prototype, "allocate", function(this: PagedStorage, length: number) {
    if (length === 0) {
      assert.equal(Reflect.get(this, "maxPages") * Reflect.get(this, "pageBytes"), defaultStorageCacheBytes);
      // Keep eviction and failure cleanup exercised with a deliberately small budget.
      Reflect.set(this, "maxPages", 2);
    }
    return allocate.call(this, length);
  });
});
afterEach(() => mock.restoreAll());
for (const mode of ["read", "init", "stdin"] as const) {
  test(`sqlite3 stages ${mode} scripts with bounded caller-backed transfers`, async () => {
    const fs = createMemoryFuseFileSystem();
    const payload = encoder.encode('\ufeff' + '.print "é😀"\r\n'.repeat(12000));
    let opened = 0, closed = 0, maxTransfer = 0, output = "", errors = "";
    const source: ByteSource = { async *[Symbol.asyncIterator]() {
      const scratch = new Uint8Array(4093);
      for (let offset = 0; offset < payload.length; offset += scratch.length) {
        const part = payload.subarray(offset, offset + scratch.length); scratch.set(part);
        yield scratch.subarray(0, part.length);
      }
    } };
    const core=fs;
    const filesystem = new Proxy(core, {get(target,key){
      if(key==='open')return async(...args:Parameters<typeof core.open>)=>{const handle=await core.open(...args);opened++;return handle;};
      if(key==='openSnapshot')return async(...args:Parameters<NonNullable<typeof core.openSnapshot>>)=>{const handle=await core.openSnapshot!(...args);opened++;return handle;};
      if(key==='createAnonymous')return async(...args:Parameters<NonNullable<typeof core.createAnonymous>>)=>{const file=await core.createAnonymous!(...args);opened++;return file;};
      if(key==='release')return async(...args:Parameters<typeof core.release>)=>{await core.release(...args);closed++;};
      if(key==='read')return async(...args:Parameters<typeof core.read>)=>{maxTransfer=Math.max(maxTransfer,args[3]);return core.read(...args);};
      if(key==='write')return async(...args:Parameters<NonNullable<typeof core.write>>)=>{maxTransfer=Math.max(maxTransfer,args[3].length);return core.write!(...args);};
      const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
    }});
    await writeFuseFile(fs, "/script", payload);
    const args = mode === "read" ? [":memory:", ".read /script"] : mode === "init" ? ["-init", "/script", ":memory:"] : [":memory:"];
    const result = await createSqlite3Command().execute({ command: "sqlite3", ...createCommandArguments(args),
      cwd: "/", env: {}, fs: filesystem, signal: new AbortController().signal,
      stdin: mode === "stdin" ? source : { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { errors += new TextDecoder().decode(bytes); } } });
    assert.equal(result.exitCode, 0, errors);
    assert.equal(output, 'é😀\n'.repeat(12000));
    assert.ok(opened > 0); assert.equal(closed, opened);
    assert.ok(maxTransfer > 0 && maxTransfer <= 16384);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["script"]);
  });
}

for (const outcome of ["read-error", "limit", "cancel", "quit"] as const) {
  test(`sqlite3 cleans staged scripts on ${outcome} without premature execution`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("script interrupted");
    let opened = 0, closed = 0, returned = false, output = "", diagnostic = "";
    const core=fs;
    const filesystem = new Proxy(core, {get(target,key){
      if(key==='open')return async(...args:Parameters<typeof core.open>)=>{const handle=await core.open(...args);opened++;return handle;};
      if(key==='openSnapshot')return async(...args:Parameters<NonNullable<typeof core.openSnapshot>>)=>{const handle=await core.openSnapshot!(...args);opened++;return handle;};
      if(key==='createAnonymous')return async(...args:Parameters<NonNullable<typeof core.createAnonymous>>)=>{const file=await core.createAnonymous!(...args);opened++;return file;};
      if(key==='release')return async(...args:Parameters<typeof core.release>)=>{await core.release(...args);closed++;};
      const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
    }});
    const source: ByteSource = { async *[Symbol.asyncIterator]() {
      try {
        yield encoder.encode(outcome === "quit" ? '.quit\n' : '.print premature\n');
        for (let i = 0; i < 8; i++) yield encoder.encode('.print ignored\n'.repeat(1024));
        if (outcome === "read-error") throw failure;
        if (outcome === "cancel") controller.abort(failure);
      } finally { returned = true; }
    } };
    const run = createSqlite3Command({ limits: outcome === "limit" ? { maxInputBytes: 100000 } : {} }).execute({
      command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {}, fs: filesystem,
      signal: controller.signal, stdin: source,
      stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } }
    });
    if (outcome === "cancel") await assert.rejects(Promise.resolve(run), error => error === failure);
    else {
      assert.equal((await run).exitCode, outcome === "quit" ? 0 : 1);
      if (outcome === "read-error") assert.match(diagnostic, /script interrupted/);
      if (outcome === "limit") assert.match(diagnostic, /maxInputBytes/);
    }
    assert.equal(output, ""); assert.equal(returned, true);
    assert.ok(opened > 0); assert.equal(closed, opened);
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  });
}
