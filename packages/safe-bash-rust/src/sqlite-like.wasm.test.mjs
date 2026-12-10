import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";
import { readFileSync } from "node:fs";
// Expected output and errors were captured from native sqlite3.
const cases = JSON.parse(readFileSync(new URL("../../safe-bash-command-sqlite3/src/like-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite LIKE matches native SQL expressions and predicates`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({ cwd: "/", forceNative: true });
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
  }
  try {
    for (const c of cases) {
      const result = await shell.exec("sqlite3 :memory:", { stdin: c.input });
      assert.deepEqual([result.exitCode, result.stdout], [c.error ? 1 : 0, c.stdout], c.name);
      if (c.error) assert.ok(result.stderr.includes(c.error), `${c.name}: ${result.stderr}`);
      else assert.equal(result.stderr, "", c.name);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
