import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite rejects unknown modes without changing output settings`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const [setup, expected] of [["", "1|2\n"], [".mode csv\n.headers on\n", "a,b\r\n1,2\r\n"], [".separator :\n", "1:2\n"], [".mode quote\n", "1,2\n"]]) {
      for (const bail of [false, true]) {
        const input = `${setup}${bail ? ".bail on\n" : ""}.mode nonsense\nSELECT 1 AS a, 2 AS b;\n`;
        const result = await shell.exec("sqlite3 :memory:", {stdin: input});
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, bail ? "" : expected, "Error: mode should be one of: ascii box column csv html insert json line list markdown quote table tabs tcl\n"]);
      }
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
