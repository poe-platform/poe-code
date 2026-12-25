import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { rgCommands } from "../../src/commands/rg/index.js";

test("published rg preserves a shell byte-valued filename operand", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/raw", Buffer.from("hit\n"));
  const fs = { ...memory,
    lookup(parent: Parameters<typeof memory.lookup>[0], name: Uint8Array, options?: Parameters<typeof memory.lookup>[2]) {
      return memory.lookup(parent, Buffer.from(name).equals(Buffer.from([102, 255])) ? Buffer.from("raw") : name, options);
    },
  };
  const shell = new Shell({ fs }).use(rgCommands());
  try {
    const result = await shell.exec("rg -l0 hit $'f\\xff'");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    assert.deepEqual(result.stdoutBytes, Uint8Array.of(102, 255, 0));
  } finally { await shell.dispose(); }
});
