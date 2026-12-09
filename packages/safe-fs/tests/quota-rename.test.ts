import {mkdirFusePath} from '../src/fs/fuse-path-mutations.js';
import {statFusePath} from '../src/fs/fuse-runtime.js';
import { renameFusePath } from '../src/fs/fuse-path-mutations.js';
import { writeFuseFile } from '../src/fs/fuse-runtime.js';
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { FileSystemQuotaError, createQuotaFuseFileSystem } from "../src/fs/quota/index.js";

for (const kind of ["file", "directory", "noReplace"] as const) {
  test(`quota serializes concurrent ${kind} rename with a byte census`, async () => {
    const raw = createMemoryFuseFileSystem();
    await mkdirFusePath(raw, "/a");
    await mkdirFusePath(raw, "/b");
    if (kind === "directory") await mkdirFusePath(raw, "/a/secret");
    await writeFuseFile(raw, kind === "directory" ? "/a/secret/file" : "/a/secret", new Uint8Array([65]));
    let reachedScan!: () => void;
    const scanning = new Promise<void>(resolve => { reachedScan = resolve; });
    let releaseScan!: () => void;
    const gate = new Promise<void>(resolve => { releaseScan = resolve; });
    const core = raw;
    const parent = await core.lookup(core.root, new TextEncoder().encode("a"));
    const readdir = core.readdir;
    core.readdir = async (...args) => {
      if (args[0] === parent.ino) { reachedScan(); await gate; }
      return readdir(...args);
    };
    let renameCalls = 0;
    const nativeRename = core.rename!;
    core.rename = (...args) => { renameCalls++; return nativeRename(...args); };
    const quota = createQuotaFuseFileSystem((raw), { maxBytes: 1 });
    const write = writeFuseFile(quota, "/new", new Uint8Array([66]));
    const rejectedWrite = assert.rejects(write, FileSystemQuotaError);
    await scanning;
    let renamed = false;
    const rename = renameFusePath(quota, "/a/secret", "/b/secret", kind === "noReplace" ? { noReplace: true } : undefined)
      .then(() => { renamed = true; });
    try {
      await setImmediate();
      assert.equal(renamed, false, "rename must wait for the census to finish");
      assert.equal(renameCalls, 0, "rename must use the same queue");
    } finally {
      releaseScan();
      await Promise.allSettled([rejectedWrite, rename]);
    }
    await rejectedWrite;
    await rename;
    assert.equal(renameCalls, 1);
    assert.equal((await statFusePath(raw, kind === "directory" ? "/b/secret/file" : "/b/secret")).size, BigInt(1));
    await assert.rejects(statFusePath(raw, "/new"), { code: "ENOENT" });
    await assert.rejects(writeFuseFile(quota, "/new", new Uint8Array([66])), FileSystemQuotaError);
    await core.forget(parent.ino, 1);
    await quota.destroy();
  });
}
