import { storageBudget } from "./storage.test-support.js";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileHandle } from "@poe-code/safe-fs";
import type { FuseInode } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import { FsError, type FuseFileSystem } from "@poe-code/safe-fs";
import { Budget } from "safe-bash-diff-engine/shared";
import { filesystem, run } from "./helpers.test-support.js";

for (const failure of ["none", "read", "cancel"] as const) test(`special inputs use bounded caller storage: ${failure}`, async t => {
  storageBudget(t, 2);
  const fs = await filesystem({ left: "", right: "" });
  const controller = new AbortController(), reason = new Error("stream stopped");
  let opened = 0, closed = 0, retired = 0, supplied = 0;
  const chunk = new Uint8Array(16384).fill(120);
  t.mock.method(Budget.prototype, "read", async () => assert.fail("whole-input collector"));
  const core = fs;
  const names = new Map<FuseInode, string>(), anonymous = new Set<FuseFileHandle>();
  const view: FuseFileSystem = {
    ...core,
    async lookup(...args) {
      const entry = await core.lookup(...args), name = new TextDecoder().decode(args[1]);
      if (name !== "left" && name !== "right") return entry;
      names.set(entry.ino, name);
      return { ...entry, attr: { ...entry.attr, type: "fifo", size: 0n } };
    },
    async getattr(...args) {
      const attr = await core.getattr(...args);
      return names.has(args[0]) ? { ...attr, type: "fifo", size: 0n } : attr;
    },
    async read(ino, fh, offset, maximum, options) {
      if (!names.has(ino)) return core.read(ino, fh, offset, maximum, options);
      if (offset < 32n * 16384n) {
        const index = offset / 16384n;
        supplied++;
        if (index === 20n && failure === "read") throw reason;
        if (index === 20n && failure === "cancel") controller.abort(reason);
        return chunk.subarray(0, maximum);
      }
      const tail = new TextEncoder().encode(names.get(ino) === "left" ? "\nold\n" : "\nnew\n");
      return tail.subarray(Number(offset - 32n * 16384n), Number(offset - 32n * 16384n) + maximum);
    },
    async createAnonymous(...args) {
      const entry = await core.createAnonymous!(...args); opened++; anonymous.add(entry.fh); return entry;
    },
    async write(...args) { assert.ok(args[3].length <= 16384); return core.write!(...args); },
    async release(...args) {
      if (anonymous.delete(args[1])) closed++; else retired++;
      await core.release(...args);
    },
  };
  let stdout = "";
  const result = await run("diff", ["left", "right"], {
    fs: view, signal: controller.signal,
    stdout: { async write(bytes) { await Promise.resolve(); stdout += new TextDecoder().decode(bytes); } },
  }).catch(error => {
    if (failure !== "cancel") throw error;
    assert.equal(error, reason);
    return { exitCode: 2, stderr: "" };
  });
  assert.equal(result.exitCode, failure === "none" ? 1 : 2, result.stderr);
  assert.equal(stdout, failure === "none" ? "2c2\n< old\n---\n> new\n" : "");
  assert.equal(retired, failure === "none" ? 2 : 1);
  assert.equal(opened, failure === "none" ? 2 : 1);
  assert.equal(closed, opened);
  assert.ok(supplied <= 64);
  assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["left", "right"]);
});

test("special input refusal propagates from the core without a path fallback", async () => {
  const fs = await filesystem({ left: "old\n", right: "new\n" });
  const core = fs;
  const view: FuseFileSystem = {
    ...core,
    async lookup(...args) {
      const entry = await core.lookup(...args);
      return new TextDecoder().decode(args[1]) === "left" ? { ...entry, attr: { ...entry.attr, type: "character", size: 0n } } : entry;
    },
    async open(ino, options) {
      if (options?.special === "character") throw new FsError("ENOTSUP");
      return core.open(ino, options);
    },
  };
  const result = await run("diff", ["left", "right"], { fs: view });
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /ENOTSUP/u);
});
