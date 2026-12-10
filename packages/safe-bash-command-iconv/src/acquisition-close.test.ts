import { writeFuseFile, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { CommandContext, FuseFileSystem, InvocationCleanup } from "safe-bash-contracts";
import { createIconvCommand } from "./index.js";

for (const origin of ["caller", "registered-close"] as const) for (const held of [false, true]) {
  test(`admitted native handle drains after ${origin}, held ${held}`, async () => {
    const memory = createMemoryFuseFileSystem(), caller = new AbortController();
    await writeFuseFile(memory, "/input", Uint8Array.of(65, 13, 10));
    const core = memory;
    let release!: () => void;
    const draining = new Promise<void>(resolve => { release = resolve; });
    let close: InvocationCleanup | undefined, closure: Promise<void> | undefined;
    let acquisitions = 0, releases = 0, reads = 0, settled = false;
    const fs: FuseFileSystem = { ...core,
      async open(...args) {
        const handle = await core.open(...args); acquisitions++;
        if (origin === "caller") caller.abort(false);
        else { assert.ok(close); closure = Promise.resolve(close()); }
        return handle;
      },
      async openSnapshot(...args) {
        const handle = await core.openSnapshot!(...args); acquisitions++;
        if (origin === "caller") caller.abort(false);
        else { assert.ok(close); closure = Promise.resolve(close()); }
        return handle;
      },
      async read() { reads++; assert.fail("closed input must never advance"); },
      async release(...args) { releases++; if (held) await draining; await core.release(...args); },
    };
    const context: CommandContext = {
      command: "iconv", args: ['/input'], cwd: "/", env: { LC_ALL: "C" }, fs, signal: caller.signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write() { assert.fail("no stdout"); } }, stderr: { async write() { assert.fail("no diagnostics after closure"); } },
      registerCleanup(cleanup) { close = cleanup; },
    };
    const execution = Promise.resolve(createIconvCommand().execute(context));
    void execution.then(() => { settled = true; }, () => { settled = true; });
    try {
      await setImmediate();
      assert.equal(acquisitions, 1);
      assert.equal(releases, 1);
      if (held) assert.equal(settled, false, "cooperative release must drain");
      assert.equal(reads, 0);
      release();
      await assert.rejects(execution, error => origin === "caller" ? Object.is(error, false) : error instanceof Error);
      assert.deepEqual(await readFuseFile(memory, "/input"), Uint8Array.of(65, 13, 10));
    } finally { release(); await execution.catch(() => {}); await closure; await core.destroy(); }
  });
}
