import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createRsvgConvertCommand } from "../src/commands/rsvg-convert/index.js";

test("the selected rsvg-convert admits shared storage before replacing output", async () => {
  const fs = createMemoryFuseFileSystem();
  const original = new TextEncoder().encode("original");
  const reason = new Error("shared memory refused");
  const context = { command: "rsvg-convert", args: createCommandArguments(["in.svg", "-o", "out.png"]).args,
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write() {} } };
  try {
    await writeFuseFile(fs, "/in.svg", new TextEncoder().encode('<svg width="32" height="32"><rect width="32" height="32" fill="red"/></svg>'));
    await writeFuseFile(fs, "/out.png", original);
    await assert.rejects(async () => createRsvgConvertCommand().execute({ ...context,
      memoryBudget: { reserve() { throw reason; } } }), error => error === reason);
    assert.deepEqual(await readFuseFile(fs, "/out.png"), original);
    let live = 0, peak = 0;
    const result = await createRsvgConvertCommand().execute({ ...context, memoryBudget: { reserve(bytes) {
      live += bytes; peak = Math.max(peak, live); return () => { live -= bytes; };
    } } });
    assert.equal(result.exitCode, 0);
    assert.equal(live, 0);
    assert.ok(peak > 32 * 32 * 4);
    assert.deepEqual((await readFuseFile(fs, "/out.png")).subarray(0, 8), Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10));
  } finally { await fs.destroy(); }
});
