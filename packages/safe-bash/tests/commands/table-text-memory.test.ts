import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createTableTextCommands } from "../../src/commands/table-text/index.js";
import { createColumnCommand } from "../../src/commands/column/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

for (const command of [...createTableTextCommands(), createColumnCommand()]) {
  test(`bundled ${command.name} retires table buffers while streaming`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/empty", new Uint8Array());
    const args = command.name === "comm" ? ["--nocheck-order", "-", "/empty"]
      : command.name === "join" ? ["--nocheck-order", "-a1", "-", "/empty"] : ["-"];
    let live = 0, peak = 0, output = "", errors = "";
    const result = await command.execute({
      command: command.name, args, fs, cwd: "/", env: { LC_ALL: "C" },
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {
        for (let index = 0; index < 32; index++) yield Uint8Array.of(97, 10);
      } },
      stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { errors += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) {
        assert.ok(live + bytes <= 16400, "consumed records must retire during streaming");
        live += bytes; peak = Math.max(peak, live);
        return () => { live -= bytes; };
      } },
    });
    assert.equal(result.exitCode, 0, errors);
    assert.ok(output.includes("a"));
    assert.ok(peak >= 8192, "published engine reserves its output buffer");
    assert.equal(live, 0);
  });
}
