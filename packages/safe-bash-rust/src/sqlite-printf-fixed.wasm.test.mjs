import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";
import { readFileSync } from "node:fs";
const cases = JSON.parse(readFileSync(new URL("../../safe-bash-command-sqlite3/src/printf-fixed-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite printf fixed-point matches native fixed-point values and storage classes`, async () => {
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
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});

for (const format of ["%.1000000000f", "%1000000000f", "%.600f%.600f"]) test(`Rust sqlite fixed-point bounds ${format} before allocation`, async () => {
  const shell = new RustWasmBash({ cwd: "/", forceNative: true, limits: { maxOutputBytes: 1024 } });
  try {
    await assert.rejects(
      shell.exec("sqlite3 :memory:", { stdin: `SELECT length(printf('${format}', 1.25, 1.25));` }),
      { name: "ShellLimitError", message: "Shell limit exceeded: maxOutputBytes" }
    );
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
