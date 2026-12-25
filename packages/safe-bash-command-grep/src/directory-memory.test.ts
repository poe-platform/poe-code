import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { shellValueBytes } from "safe-bash-contracts/value";
import { options } from "safe-bash-io-engine/internal";
import { grepFiles } from "./grep-files.js";

for (const early of [false, true]) test(`recursive grep owns directory storage until iterator retirement: early=${early}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/sub");
  await writeFuseFile(fs, "/sub/é", new Uint8Array());
  let live = 0;
  const context: CommandContext = {
    command: "grep", args: [], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
  };
  try {
    const iterator = grepFiles(context, options(["-r", "/"], "r"), [], () => assert.fail("unexpected diagnostic"));
    let visited = 0;
    for await (const entry of iterator) {
      assert.deepEqual(shellValueBytes(entry.name), new TextEncoder().encode("/sub/é"));
      assert.ok(live > 0, "both ancestor listings remain admitted while suspended");
      visited++;
      if (early) break;
    }
    assert.equal(visited, 1);
    assert.equal(live, 0);
  } finally { await fs.destroy(); }
});
