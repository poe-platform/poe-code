import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "../dist/index.js";
import { readFileSync } from "node:fs";
const cases = JSON.parse(readFileSync(new URL("../../safe-bash-command-sqlite3/src/printf-decimal-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite printf decimal matches native`, async () => {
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

test("Rust sqlite decimal formatting checks limits before expansion", async () => {
  for (const limit of ["maxOutputBytes", "maxMemoryBytes"]) {
    for (const format of ["%1000000d", "%.1000000i", "%,0100u", "%80d%80d"]) {
      const shell = new RustWasmBash({forceNative: true, limits: {[limit]: 128}});
      try {
        await assert.rejects(shell.exec("sqlite3 :memory:", {stdin: `SELECT printf('${format}',12,34);`}), error => {
          assert.ok(String(error).includes(limit), String(error));
          return true;
        });
      } finally { await shell.dispose(); }
    }
  }
});
