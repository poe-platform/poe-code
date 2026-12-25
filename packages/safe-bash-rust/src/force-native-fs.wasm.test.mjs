import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createRustWasmBash } from "./index.js";

for (const suppliedAt of ["construction", "execution"]) {
  for (const forceNative of [true, false]) {
    test(`supplied filesystem at ${suppliedAt} honors forceNative=${forceNative}`, {skip: !WebAssembly.Suspending}, async () => {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/workspace");
      let factories = 0, executions = 0, disposals = 0;
      const shell = await createRustWasmBash({
        forceNative,
        fs: suppliedAt === "construction" ? fs : undefined,
        deviceView: "provided",
        companionFactory() {
          factories++;
          return {fs, shell: {
            async exec(script, options) {
              executions++;
              assert.equal(script, "printf native > output; cat output");
              await writeFuseFile(options.fs, "/workspace/output", Buffer.from("companion"));
              return {exitCode: 73, stdout: "companion", stderr: ""};
            },
            async dispose() { disposals++; },
          }};
        },
      });
      try {
        for (let call = 0; call < 2; call++) {
          const result = await shell.exec("printf native > output; cat output",
            suppliedAt === "execution" ? {fs} : {});
          assert.deepEqual([factories, executions], forceNative ? [0, 0] : [1, call + 1]);
          assert.deepEqual([result.exitCode, result.stdout, result.stderr],
            forceNative ? [0, "native", ""] : [73, "companion", ""]);
          assert.equal(Buffer.from(await readFuseFile(fs, "/workspace/output")).toString(),
            forceNative ? "native" : "companion");
        }
      } finally {
        await shell.dispose();
        try {
          assert.equal(disposals, factories);
          await writeFuseFile(fs, "/workspace/after-dispose", Buffer.from("caller owns fs"));
          assert.equal(Buffer.from(await readFuseFile(fs, "/workspace/after-dispose")).toString(), "caller owns fs");
        } finally { await fs.destroy(); }
      }
    });
  }

  test(`forceNative rejects unsupported host execution at ${suppliedAt} without a companion`, async t => {
    const descriptors = Object.getOwnPropertyDescriptors(WebAssembly);
    for (const key of ["Suspending", "promising"]) {
      Object.defineProperty(WebAssembly, key, {configurable: true, value: undefined});
    }
    t.after(() => {
      for (const key of ["Suspending", "promising"]) {
        if (descriptors[key]) Object.defineProperty(WebAssembly, key, descriptors[key]);
        else delete WebAssembly[key];
      }
    });
    const fs = createMemoryFuseFileSystem();
    let factories = 0;
    const shell = await createRustWasmBash({
      forceNative: true,
      fs: suppliedAt === "construction" ? fs : undefined,
      companionFactory() { factories++; throw new Error("unexpected companion"); },
    });
    try {
      await assert.rejects(shell.exec("printf native", suppliedAt === "execution" ? {fs} : {}),
        new TypeError("Executing with a host filesystem requires WebAssembly Promise Integration"));
      assert.equal(factories, 0);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
