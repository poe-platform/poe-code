import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { RustWasmBash } from "./index.js";
const fixture = JSON.parse(readFileSync(new URL("../../safe-bash-command-sqlite3/src/dump-temporary-case.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} public SQLite dump excludes temporary state`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({ cwd: "/", forceNative: true });
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
  }
  try {
    for (const setup of [".parameter set @hidden 42\n", fixture.setup]) {
      const dump = await shell.exec(`sqlite3 :memory: <<'SQL'\n${setup}.dump\nSQL`);
      assert.deepEqual([dump.exitCode, dump.stderr], [0, ""]);
      for (const hidden of ["hidden", "private", "sqlite_parameters"]) assert.ok(!dump.stdout.toLowerCase().includes(hidden), dump.stdout);
      if (setup === fixture.setup) {
        const restored = await shell.exec(`sqlite3 :memory: <<'SQL'\n${dump.stdout}${fixture.query}\nSQL`);
        assert.deepEqual([restored.exitCode, restored.stdout, restored.stderr], [0, fixture.stdout, ""]);
      }
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});
