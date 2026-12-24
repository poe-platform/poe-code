import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, type CommandContext } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/core.js";
import { createMmdcCommand } from "../../src/commands/mmdc/index.js";

for (const format of ["svg", "png"]) {
  test(`bundled mmdc reserves ${format} storage through publication and releases it`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const encoder = new TextEncoder();
    await writeFuseFile(fs, "/input.mmd", encoder.encode("flowchart LR\nA[Start] --> B[Done]\n"));
    const args = createCommandArguments(["-i", "/input.mmd", "-o", `/out.${format}`, "-w", "160", "-H", "100", "--quiet"]);
    const context: CommandContext = {
      command: "mmdc", args: args.args, fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
    };
    const command = createMmdcCommand();
    let calls = 0;
    let live = 0;
    assert.equal((await command.execute({ ...context, memoryBudget: { reserve(bytes) {
      calls++;
      live += bytes;
      return () => { live -= bytes; };
    } } })).exitCode, 0);
    assert.ok(calls > 1);
    assert.equal(live, 0);
    assert.ok((await readFuseFile(fs, `/out.${format}`)).byteLength > 0);

    for (const stopAt of [1, calls]) {
      await writeFuseFile(fs, `/out.${format}`, encoder.encode("original"));
      const reason = new Error("owner-memory-refusal");
      let observed = 0;
      await assert.rejects(async () => command.execute({ ...context, memoryBudget: { reserve(bytes) {
        if (++observed === stopAt) throw reason;
        live += bytes;
        return () => { live -= bytes; };
      } } }), error => error === reason);
      assert.equal(live, 0);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/out.${format}`)), "original");
    }
  });
}
