import assert from "node:assert/strict";
import test from "node:test";
import { MemoryFileSystem } from "@poe-code/safe-fs";
import type { FuseCreatedEntry, FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { createReplay } from "./replay.js";

for (const failure of ["metadata", "cancel"] as const) test(`replay acquisition retires its anonymous file when initial metadata fails: ${failure}`, async () => {
  const memory = new MemoryFileSystem(), core = memory.fuse!;
  const controller = new AbortController();
  const reason = new Error("initial replay metadata failed");
  let acquired: FuseCreatedEntry | undefined;
  let released = 0, forgotten = 0;
  const fs: FuseFileSystem = { ...core,
    async createAnonymous(...args) { return acquired = await core.createAnonymous!(...args); },
    async getattr(...args) {
      if (acquired && args[0] === acquired.ino && args[1] === acquired.fh) {
        if (failure === "cancel") controller.abort(reason);
        throw reason;
      }
      return core.getattr(...args);
    },
    async release(...args) { if (args[0] === acquired?.ino) released++; await core.release(...args); },
    async forget(...args) { if (args[0] === acquired?.ino) forgotten += args[1]; await core.forget(...args); },
  };
  try {
    await assert.rejects(createReplay(fs, "/", controller.signal), error => error === reason);
    assert.equal(released, 1);
    assert.equal(forgotten, 1);
    assert.deepEqual(await memory.readdir("/"), []);
  } finally { await core.destroy(); }
});
