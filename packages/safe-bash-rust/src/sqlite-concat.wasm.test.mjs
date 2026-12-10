import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import additionalCases from "../tests/fixtures/sqlite-concat.json" with { type: "json" };
import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/concat-cases.json" with { type: "json" };

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite concat preserves text bytes and nulls`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({ forceNative: true });
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
  }
  try {
    for (const item of [...cases, ...additionalCases]) {
      const result = await shell.exec("sqlite3 :memory:", { stdin: item.input });
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, item.stdout, ""], item.name);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});
