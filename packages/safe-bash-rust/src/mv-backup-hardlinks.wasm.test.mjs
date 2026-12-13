import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { RustWasmBash } from "./index.js";

for (const flags of ["-b", "--backup=numbered"]) {
  test(`mv ${flags} moves one hard-link alias after backing up the other`, async () => {
    const shell = new RustWasmBash({cwd: "/", forceNative: true});
    try {
      const setup = await shell.exec("printf PAYLOAD > source; ln source target");
      assert.equal(setup.exitCode, 0, setup.stderr);
      const result = await shell.exec(`mv ${flags} source target`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
      await assert.rejects(statFusePath(shell.fs, "/source"), {code: "ENOENT"});
      for (const path of ["/target", flags === "-b" ? "/target~" : "/target.~1~"]) {
        assert.deepEqual(await readFuseFile(shell.fs, path), new TextEncoder().encode("PAYLOAD"));
        assert.equal((await statFusePath(shell.fs, path)).nlink, 2n);
      }
    } finally {
      await shell.dispose();
    }
  });
}


test("mv backup still rejects a distinct source changed during backup", {skip: !WebAssembly.Suspending}, async () => {
  const memory = createMemoryFuseFileSystem();
  const fs = new Proxy(memory, {get(target, key) {
    if (key === "rename") return async (...args) => {
      await target.rename(...args);
      if (new TextDecoder().decode(args[3]) === "target~") {
        await writeFuseFile(memory, "/source", new TextEncoder().encode("CHANGED"));
      }
    };
    const value = Reflect.get(target, key);
    return typeof value === "function" ? value.bind(target) : value;
  }});
  const shell = new RustWasmBash({fs, cwd: "/", forceNative: true});
  try {
    await writeFuseFile(memory, "/source", new TextEncoder().encode("SOURCE"));
    await writeFuseFile(memory, "/target", new TextEncoder().encode("KEEP"));
    const result = await shell.exec("mv -b source target");
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /EAGAIN/);
    assert.deepEqual(await readFuseFile(memory, "/source"), new TextEncoder().encode("CHANGED"));
    assert.deepEqual(await readFuseFile(memory, "/target"), new TextEncoder().encode("KEEP"));
    await assert.rejects(statFusePath(memory, "/target~"), {code: "ENOENT"});
  } finally {
    await shell.dispose();
    await memory.destroy();
  }
});
