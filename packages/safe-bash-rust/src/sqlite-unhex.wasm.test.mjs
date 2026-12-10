import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";
import { readFileSync } from "node:fs";
const cases = JSON.parse(readFileSync(new URL("../../safe-bash-command-sqlite3/src/unhex-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite unhex byte preservation, separators and coercion`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({ cwd: "/", forceNative: true });
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
  }
  try {
    for (const c of cases) {
      const result = await shell.exec("sqlite3 :memory:", { stdin: c.input });
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, c.stdout, ""], c.name);
    }
    for (const expression of ["unhex()", "unhex('61','','')", "unhex(NULL,'','')"]) {
      const result = await shell.exec("sqlite3 :memory:", { stdin: `SELECT ${expression};` });
      assert.notEqual(result.exitCode, 0, expression);
      assert.match(result.stderr, /wrong number of arguments to function unhex\(\)/, expression);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
