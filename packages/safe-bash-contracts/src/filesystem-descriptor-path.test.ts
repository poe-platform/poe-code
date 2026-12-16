import { writeFuseFile, readFuseFile, mkdirFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { BytePath } from "@poe-code/safe-fs/contracts";
import { openCommandFile } from "./filesystem-descriptor.js";
import { bindFileOutputBudget, budgetedFileOutput } from "./filesystem-output-budget.js";

for (const name of [Uint8Array.of(255), Uint8Array.of(255, 49), Uint8Array.of(49)]) {
  test(`descriptor budget detection preserves native symlink target bytes ${name}`, async () => {
    const encoder = new TextEncoder();
    const memory = createMemoryFuseFileSystem();
    await mkdirFusePath(memory, "/dev/fd", { recursive: true });
    await writeFuseFile(memory, "/dev/fd/backing", encoder.encode("original"));
    await symlinkFusePath(memory, "/dev/fd/backing", "/link");
    const nativeTarget = new Uint8Array([...encoder.encode("/dev/fd/"), ...name]);
    let targetLookups = 0;
    const fs = new Proxy(memory, {
      get(target, key) {
        if (key === budgetedFileOutput) return (path: string) => path === "/dev/fd/1";
        if (key === "readlink") return async () => nativeTarget;
        if (key === "lookup") return async (...args: Parameters<typeof target.lookup>) => {
          if (Buffer.from(args[1]).equals(name)) {
            targetLookups++;
            return target.lookup(args[0], encoder.encode("backing"), args[2]);
          }
          return target.lookup(...args);
        };
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const context = { fs, signal: new AbortController().signal, registerCleanup() {} };
    let budgetedBytes = 0;
    bindFileOutputBudget(context, sink => sink, async (bytes, write) => {
      budgetedBytes += bytes.byteLength;
      return write();
    });
    const descriptor = await openCommandFile(context, new BytePath(encoder.encode("/link")), { access: "readwrite", flag: "r" });
    try {
      assert.deepEqual(await descriptor.read(0n, 8), encoder.encode("original"));
      assert.equal(await descriptor.write(0n, encoder.encode("changed!")), 8);
      assert.equal(budgetedBytes, name[0] === 49 ? 0 : 8);
      assert.equal(targetLookups, 1);
      assert.deepEqual(await readFuseFile(memory, "/dev/fd/backing"), encoder.encode("changed!"));
    } finally {
      await descriptor.release();
      await fs.destroy();
    }
  });
}
