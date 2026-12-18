import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "../../src/contracts/index.js";
import { createCpCommand } from "../../src/commands/cp/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

test("published cp propagates execution-budget rejection before recursive copying", async () => {
  const fs = createMemoryFuseFileSystem(), reason = new Error("copy execution budget exhausted");
  try {
    await mkdirFusePath(fs, "/s");
    await writeFuseFile(fs, "/s/file", Uint8Array.of(7));
    let checks = 0;
    await assert.rejects(async () => createCpCommand().execute({
      command: "cp", args: ["-R", "/s", "/d"], fs, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() { assert.fail("exhaustion must not write stdout"); } },
      stderr: { async write() { assert.fail("exhaustion must not become a diagnostic"); } },
      checkBudget() { checks++; throw reason; },
    }), error => error === reason);
    assert.equal(checks, 1);
    await assert.rejects(statFusePath(fs, "/d"), { code: "ENOENT" });
  } finally { await fs.destroy(); }
});
