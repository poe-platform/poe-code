import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { evalSyncDate } from "safe-bash-command-date/date";
import { createDateCommands } from "../../src/commands/date/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled date preserves reference nanoseconds through async fallback", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/stamp", new Uint8Array());
  const mtimeNs = 1700000000123456789n;
  const fs = { ...memory, async lookup(...args: Parameters<typeof memory.lookup>) {
    const entry = await memory.lookup(...args);
    return { ...entry, attr: { ...entry.attr, mtimeNs } };
  } };
  const shell = new Shell({ fs, commands: new CommandRegistry(createDateCommands()) });
  try {
    assert.equal(evalSyncDate(["-r", "/stamp", "+%s.%N"], undefined, undefined, undefined,
      () => Number(mtimeNs) / 1e6), undefined);
    const result = await shell.exec('date -u -d "@$(date -r /stamp +%s.%N)" +%s.%N');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "1700000000.123456789\n");
  } finally {
    await shell.dispose();
  }
});
