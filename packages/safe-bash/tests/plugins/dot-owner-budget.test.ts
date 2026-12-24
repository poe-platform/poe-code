import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createDotCommand } from "../../src/commands/dot/index.js";

for (const format of ["svg", "png"]) {
  test(`bundled dot checks the direct owner during ${format} work`, async () => {
    const fs = createMemoryFuseFileSystem();
    const original = new TextEncoder().encode("existing output");
    await writeFuseFile(fs, "/in.dot", new TextEncoder().encode("digraph { a -> b }"));
    await writeFuseFile(fs, "/out", original);
    const reason = new RangeError("owner declined cpu");
    let refuse = true, calls = 0;
    const execute = () => createDotCommand().execute({
      command: "dot", args: [`-T${format}`, "/in.dot", "-o", "/out"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write() { assert.fail("unexpected diagnostic"); } },
      checkBudget() { if (++calls === 10 && refuse) throw reason; }
    });
    await assert.rejects(async () => execute(), error => error === reason);
    assert.equal(calls, 10);
    assert.deepEqual(await readFuseFile(fs, "/out"), original);
    refuse = false;
    calls = 0;
    assert.deepEqual(await execute(), { exitCode: 0 });
    assert.ok(calls > 10);
    const bytes = await readFuseFile(fs, "/out");
    if (format === "svg") assert.ok(new TextDecoder().decode(bytes).includes("<svg"));
    else assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  });
}
