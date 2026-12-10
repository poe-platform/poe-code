import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq evaluates binary expressions on empty contexts`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    assert.equal((await shell.exec("printf 'a: 1\\n---\\na: 2\\n' > /input.yml")).exitCode, 0);
    for (const mode of ["eval", "eval-all"]) {
      for (const [body, expected] of [
        ["1 + 2", "3\n"], ['"x" + "y"', '"xy"\n'], ["1 < 2", "true\n"],
        ["null // 3", "3\n"], ['false and ("x" - 1)', "false\n"], ['true or ("x" - 1)', "true\n"],
        [". + 1", ""], ["1 + .", ""], [". == null", ""], [". // 1", ""], ['. + ("x" - 1)', ""],
        ["1 == .", "false\n"], ["1 < .", "false\n"], ["true and .", "false\n"],
        ["false or .", "false\n"], ["true or .", "true\n"], ["false and .", "false\n"],
      ]) {
        const result = await shell.exec(`yq ${mode} -ojson -I0 'select(false) | (${body})' /input.yml`);
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected.repeat(mode === "eval" ? 2 : 1), ""], body);
      }
      const result = await shell.exec(`yq ${mode} -ojson -I0 '($missing <= $missing) | [filename,fileIndex,documentIndex]' /input.yml`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, '["",0,0]\n'.repeat(mode === "eval" ? 2 : 1), ""]);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
