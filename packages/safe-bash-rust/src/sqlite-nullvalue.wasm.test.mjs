import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite3 validates and decodes nullvalue arguments`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const [argument, expected] of [
      [String.raw`"a\tb"`, "a\tb\n"],
      [String.raw`"a\"b"`, 'a"b\n'],
      [String.raw`"a\""`, 'a"\n'],
      [String.raw`'a\tb'`, "a\\tb\n"],
      ['""', "\n"],
      [String.raw`"\xC3\xA9"`, "é\n"],
      [String.raw`"a\0tail"`, "a\n"],
    ]) {
      const result = await shell.exec(`sqlite3 :memory: <<'SQL'\n.nullvalue ${argument}\nSELECT NULL;\nSQL`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""], argument);
    }
    for (const argument of ["", "one two"]) for (const bail of [false, true]) {
      const result = await shell.exec(`sqlite3 ${bail ? "-bail " : ""}:memory: <<'SQL'\n.nullvalue before\n.nullvalue ${argument}\nSELECT NULL;\nSQL`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, bail ? "" : "before\n", "Usage: .nullvalue STRING\n"]);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
