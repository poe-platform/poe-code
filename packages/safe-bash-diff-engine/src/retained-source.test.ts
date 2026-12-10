import { writeFuseFile } from "@poe-code/safe-fs/core";
import assert from "node:assert/strict";
import test from "node:test";
import { type FuseFileSystem, createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { Budget, inspect } from "./shared.js";

for (const scenario of ["short", "stale", "error", "cancel", "return"] as const) {
  test(`retained block source retires handles: ${scenario}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", new Uint8Array([65, 66, 67]));
    const controller = new AbortController();
    const reason = new Error("injected failure");
    let closed = 0, reads = 0;
    const core = fs;
    const view: FuseFileSystem = {
      ...core,
      async getattr(...args) {
        const attr = await core.getattr(...args);
        return scenario === "stale" && reads ? { ...attr, size: 4n } : attr;
      },
      async read(ino, fh, position, length, options) {
        reads++;
        if (scenario === "error") throw reason;
        if (scenario === "cancel") controller.abort(reason);
        return core.read(ino, fh, position, Math.min(length, 1), options);
      },
      async release(...args) { closed++; await core.release(...args); },
    };
    const budget = new Budget({
      command: "diff", args: [], cwd: "/", env: {}, fs: view, stdin: toByteSource(""),
      signal: controller.signal, stdout: { async write() {} }, stderr: { async write() {} },
    }, {});
    await inspect(budget, "/file");
    const source = budget.diffSource("/file");
    const consume = async () => {
      const bytes: number[] = [];
      for await (const block of source) bytes.push(...block);
      return bytes;
    };
    if (scenario === "return") {
      assert.deepEqual((await source.next()).value, new Uint8Array([65]));
      await source.return(undefined);
    } else if (scenario === "stale") await assert.rejects(consume(), /changed while reading/u);
    else if (scenario === "error" || scenario === "cancel") await assert.rejects(consume(), error => error === reason);
    else assert.deepEqual(await consume(), [65, 66, 67]);
    assert.equal(closed, 1);
    await budget.close();
  });
}

test("cancellation drains an admitted retained read before closing its handle", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new Uint8Array([65]));
  const controller = new AbortController();
  let release!: (bytes: Uint8Array) => void;
  let started!: () => void;
  const entered = new Promise<void>(resolve => { started = resolve; });
  let closed = false;
  const core = fs;
  const view: FuseFileSystem = {
    ...core,
    read: () => new Promise<Uint8Array>(resolve => { release = resolve; started(); }),
    async release(...args) { closed = true; await core.release(...args); },
  };
  const budget = new Budget({
    command: "diff", args: [], cwd: "/", env: {}, fs: view, stdin: toByteSource(""),
    signal: controller.signal, stdout: { async write() {} }, stderr: { async write() {} },
  }, {});
  await inspect(budget, "/file");
  const source = budget.diffSource("/file");
  const pending = source.next();
  await entered;
  const reason = new Error("cancel read");
  controller.abort(reason);
  assert.equal(closed, false);
  release(new Uint8Array([65]));
  await assert.rejects(pending, error => error === reason);
  assert.equal(closed, true);
  await budget.close();
});
