import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createLineEndingExecutor } from "./command.js";

for (const reason of [false, 0, "", null]) {
  test(`destination getter cancellation prevents native admission: ${JSON.stringify(reason)}`, async context => {
    const memory = createMemoryFuseFileSystem();
    context.after(() => memory.destroy());
    const original = new TextEncoder().encode("a\r\n");
    await writeFuseFile(memory, "/in", original);
    const caller = new AbortController();
    const calls = { getters: 0, getattr: 0, createAnonymous: 0, write: 0, publish: 0, stdout: 0, stderr: 0 };
    const fs = new Proxy(memory, { get(target, key) {
      if (key === "getattr") {
        calls.getters++;
        caller.abort(reason);
        return async () => { calls.getattr++; assert.fail("aborted getter method admitted"); };
      }
      if (key === "createAnonymous" || key === "write" || key === "publish") {
        return async () => { calls[key]++; assert.fail("cancelled conversion mutated the filesystem"); };
      }
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    await assert.rejects(async () => createLineEndingExecutor("dos2unix", {})({
      command: "dos2unix", args: ["-q", "-k", "in"], cwd: "/", env: {}, fs,
      signal: caller.signal, stdin: toByteSource(""),
      stdout: { async write() { calls.stdout++; } }, stderr: { async write() { calls.stderr++; } },
    }), error => Object.is(error, reason));
    assert.deepEqual(calls, { getters: 1, getattr: 0, createAnonymous: 0, write: 0, publish: 0, stdout: 0, stderr: 0 });
    assert.deepEqual(await readFuseFile(memory, "/in"), original);
  });
}

for (const reject of [false, true]) {
  test(`destination revision getter preserves receiver and provider result: reject=${reject}`, async context => {
    const memory = createMemoryFuseFileSystem();
    context.after(() => memory.destroy());
    await writeFuseFile(memory, "/in", new TextEncoder().encode("a\r\n"));
    const reason = Object.freeze({ provider: "revision rejected" });
    let calls = 0;
    const fs = new Proxy(memory, { get(target, key) {
      if (key === "getattr") return async function(this: unknown, ...args: Parameters<typeof memory.getattr>) {
        assert.equal(this, fs);
        // Path traversal also reads attributes without a destination revision.
        if (args[2]?.expected === undefined) return memory.getattr(...args);
        calls++;
        if (reject) throw reason;
        return memory.getattr(...args);
      };
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const execution = createLineEndingExecutor("dos2unix", {})({
      command: "dos2unix", args: ["-q", "-k", "in"], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write() {} },
    });
    if (reject) await assert.rejects(async () => execution, error => error === reason);
    else assert.equal((await execution).exitCode, 0);
    assert.equal(calls, 1);
    assert.deepEqual(await readFuseFile(memory, "/in"), new TextEncoder().encode(reject ? "a\r\n" : "a\n"));
  });
}
