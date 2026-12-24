import assert from "node:assert/strict";
import test from "node:test";
import {gzipSync} from "node:zlib";
import {RustWasmBash} from "./index.js";

test("Rust compressed grep aliases use native matchers and decompression budgets", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const [name, stdout] of [["zegrep", "alpha\nbeta\nalpha|beta\n"], ["zfgrep", "alpha|beta\n"]]) {
      const result = await shell.exec(`${name} 'alpha|beta'`, {stdin: gzipSync("alpha\nbeta\nalpha|beta\n")});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""]);
      assert.equal((await shell.exec(`command -v ${name}`)).stdout, `${name}\n`);
      const miss = await shell.exec(`${name} absent`, {stdin: gzipSync("alpha\n")});
      assert.deepEqual([miss.exitCode, miss.stdout, miss.stderr], [1, "", ""]);
      await assert.rejects(shell.exec(`${name} x`, {
        stdin: gzipSync("x".repeat(262144)), limits: {maxMemoryBytes: 65536},
      }), {name: "ShellLimitError", limit: "maxMemoryBytes"});
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
