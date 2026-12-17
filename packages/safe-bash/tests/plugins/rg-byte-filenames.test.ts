import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { rgCommands } from "../../src/commands/rg/index.js";

test("bundled rg retains native filename bytes through shell JSON output", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/raw", new TextEncoder().encode("hit\n"));
  await writeFuseFile(memory, "/valid", new TextEncoder().encode("hit\n"));
  const fs = { ...memory,
    async lookup(parent: Parameters<typeof memory.lookup>[0], name: Uint8Array, options?: Parameters<typeof memory.lookup>[2]) {
      return memory.lookup(parent, name.length === 1 && name[0] === 255 ? new TextEncoder().encode("raw") : name, options);
    },
    async readdir(...args: Parameters<typeof memory.readdir>) {
      const page = await memory.readdir(...args);
      return { ...page, entries: page.entries.map(entry => ({ ...entry, name: new TextDecoder().decode(entry.name) === "raw" ? Uint8Array.of(255) : entry.name })) };
    },
  };
  const shell = new Shell({ fs }).use(rgCommands());
  try {
    const result = await shell.exec("rg --json hit /");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    const matches = result.stdout.trim().split("\n").map(line => JSON.parse(line)).filter(event => event.type === "match");
    assert.deepEqual(matches.map(event => event.data.path), [{ text: "/valid" }, { bytes: "L/8=" }]);
  } finally { await shell.dispose(); }
});
