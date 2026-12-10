import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq creates scalar literals independently of input metadata`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    assert.equal((await shell.exec("printf 'a: 1\\n---\\na: 2\\n' > /input.yml")).exitCode, 0);
    for (const [expression, expected] of [
      ["select(false) | 1", "1\n"],
      ["select(false) | null", "null\n"],
      ["1 | [filename,fileIndex,documentIndex]", '["",0,0]\n["",0,0]\n'],
      [".a | 1 | [filename,fileIndex,documentIndex]", '["",0,0]\n["",0,0]\n'],
      ["1 | . + 2", "3\n3\n"],
      ["1 | [.]", "[1]\n[1]\n"],
    ]) {
      const result = await shell.exec(`yq ea -ojson -I0 '${expression}' /input.yml`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
