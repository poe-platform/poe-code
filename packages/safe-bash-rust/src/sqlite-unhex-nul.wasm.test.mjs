import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";
import { readFileSync } from "node:fs";
const cases = JSON.parse(readFileSync(new URL("../../safe-bash-command-sqlite3/src/unhex-nul-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} public sqlite UNHEX NUL boundary matches native`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({ cwd: "/", forceNative: true });
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
  }
  try {
    for (const [index, item] of cases.entries()) {
      for (const [input, stdout] of [
        [item.input, item.stdout],
        ["SELECT typeof(value),hex(value) FROM decoded;", item.stdout.split("\n").slice(-2).join("\n")],
      ]) {
        const result = await shell.exec(`sqlite3 /unhex${index}.db`, { stdin: input });
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""], item.name);
      }
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
