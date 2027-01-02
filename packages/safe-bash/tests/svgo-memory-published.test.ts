import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSvgoCommand } from "../src/commands/svgo/index.js";

test("published svgo reserves shared memory before replacing a file and retires it afterward", async () => {
  const fs = createMemoryFuseFileSystem();
  const original = new TextEncoder().encode("original");
  const context = {
    command: "svgo", args: createCommandArguments(["in.svg", "--multipass", "-q", "-o", "out.svg"]).args,
    fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() { assert.fail("unexpected stdout"); } },
    stderr: { async write() { assert.fail("unexpected stderr"); } }
  };
  try {
    await writeFuseFile(fs, "/in.svg", new TextEncoder().encode('<svg><rect width="32" height="32"/></svg>'));
    await writeFuseFile(fs, "/out.svg", original);
    const reason = new RangeError("shared SVG memory refused");
    await assert.rejects(async () => createSvgoCommand().execute({ ...context, memoryBudget: {
      reserve() { throw reason; }
    } }), error => error === reason);
    assert.deepEqual(await readFuseFile(fs, "/out.svg"), original);
    let live = 0, peak = 0;
    assert.deepEqual(await createSvgoCommand().execute({ ...context, memoryBudget: {
      reserve(bytes) {
        live += bytes; peak = Math.max(peak, live);
        return () => { live -= bytes; };
      }
    } }), { exitCode: 0 });
    // The published Node guest reserves its initial 16 MiB plus live SVG storage.
    assert.ok(peak > 16 * 1024 * 1024);
    assert.equal(live, 0);
    assert.match(new TextDecoder().decode(await readFuseFile(fs, "/out.svg")), /<path/);
  } finally { await fs.destroy(); }
});
