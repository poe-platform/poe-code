import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq emits an array after an empty selection`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const mode of ["eval", "eval-all"]) for (const expression of ["select(false) | [.]", 'select(false) | [1 + {}]']) {
      const result = await shell.exec(`printf 'a: 1\\n---\\na: 2\\n' | yq ${mode} -e -ojson -I0 '${expression}'`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, mode === "eval" ? "[]\n[]\n" : "[]\n", ""]);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
