import assert from "node:assert/strict";
import test from "node:test";
import { createProcessSignalChannel } from "safe-bash-contracts/process";
import { FsError } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { ddCommands } from "../../src/commands/dd/index.js";

test("bundled dd reports through the shell signal channel and interrupts retained reads", async t => {
  const fs = createMemoryFuseFileSystem();
  const signals = createProcessSignalChannel();
  await writeFuseFile(fs, "/input", new TextEncoder().encode("abcdef"));
  const read = fs.read;
  let reads = 0;
  fs.read = async (...args) => {
    reads++;
    if (reads === 2 || reads === 3) {
      await signals.send({ name: reads === 2 ? "SIGUSR1" : "SIGINT", number: reads === 2 ? 10 : 2, target: "process-group" });
    }
    return read(...args);
  };
  const shell = new Shell({ fs }).use(ddCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const result = await shell.exec("dd if=/input bs=2 status=noxfer", { processSignals: signals });
  assert.equal(result.exitCode, 130, result.stderr);
  assert.equal(result.stdout, "abcd");
  assert.equal(result.stderr, "1+0 records in\n1+0 records out\n2+0 records in\n2+0 records out\n");
  await assert.rejects(signals.send({ name: "SIGUSR1", number: 10, target: "process-group" }), /No process signal subscriber/);
});

test("bundled dd does not mistake an interrupted opaque shell input for EOF", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(ddCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const stdin = (async function* () {
    yield new TextEncoder().encode("ab");
    throw new FsError("EINTR");
  })();
  const result = await shell.exec("dd bs=2 conv=noerror status=none", { stdin });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "ab");
  assert.equal(result.stderr, "dd: interrupted input stream cannot resume\n");
});
