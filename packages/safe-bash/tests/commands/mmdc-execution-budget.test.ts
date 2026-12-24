import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, type CommandContext } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/core.js";
import { createMmdcCommand } from "../../src/commands/mmdc/index.js";

test("bundled mmdc honors the owner budget before replacing output", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const encoder = new TextEncoder();
  await writeFuseFile(fs, "/input.mmd", encoder.encode("flowchart LR\nA[Start] --> B[Done]\n"));
  const carrier = createCommandArguments(["-i", "/input.mmd", "-o", "/out.svg", "-w", "160", "-H", "100", "--quiet"]);
  const chunks: Uint8Array[] = [];
  const context: CommandContext = {
    command: "mmdc", args: carrier.args, argumentValues: carrier,
    fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { chunks.push(bytes); } },
    stderr: { async write(bytes) { chunks.push(bytes); } }
  };
  const command = createMmdcCommand();
  let checks = 0;
  assert.equal((await command.execute({ ...context, checkBudget() { checks++; } })).exitCode, 0);
  assert.ok(checks > 1);
  assert.ok(new TextDecoder().decode(await readFuseFile(fs, "/out.svg")).startsWith("<svg"));

  await writeFuseFile(fs, "/out.svg", encoder.encode("original"));
  const reason = new Error("owner-publication-stop");
  let observed = 0;
  await assert.rejects(async () => command.execute({
    ...context,
    checkBudget() { if (++observed === checks) throw reason; }
  }), error => error === reason);
  assert.equal(observed, checks);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.svg")), "original");
  assert.deepEqual(chunks, []);
});
