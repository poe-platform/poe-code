import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/dump-temporary-cases.json" with {type: "json"};

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite dumps omit temporary objects and bindings`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    const dump = await shell.exec("sqlite3 :memory:", {stdin: cases[0].sql});
    assert.deepEqual([dump.exitCode, dump.stderr], [0, ""]);
    for (const name of ["transient", "temp_idx", "temp_on_keep", "temp_seq", "sqlite_parameters", "@hidden"]) {
      assert.ok(!dump.stdout.includes(name), dump.stdout);
    }
    const restored = await shell.exec("sqlite3 :memory:", {
      stdin: dump.stdout + "\nSELECT name FROM sqlite_master ORDER BY name;\nSELECT * FROM keep;",
    });
    assert.deepEqual([restored.exitCode, restored.stdout, restored.stderr], [0, "keep\n7\n", ""]);
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
