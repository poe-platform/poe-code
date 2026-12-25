import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { grepCommands } from "../../src/commands/grep/index.js";
import { egrepCommands } from "../../src/commands/egrep/index.js";
import { fgrepCommands } from "../../src/commands/fgrep/index.js";
import { rgrepCommands } from "../../src/commands/rgrep/index.js";

test("bundled grep family traverses byte directory entries through Shell", async () => {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, "/work/raw-dir", { recursive: true });
  await writeFuseFile(memory, "/work/raw-dir/raw-file", Buffer.from("hit\n"));
  await writeFuseFile(memory, "/work/plain", Buffer.from("hit\n"));
  const names = new Map([["raw-dir", Buffer.from([100, 254])], ["raw-file", Buffer.from([102, 255])]]);
  const fs = { ...memory,
    async lookup(parent: Parameters<typeof memory.lookup>[0], name: Uint8Array, options?: Parameters<typeof memory.lookup>[2]) {
      const original = [...names].find(([, bytes]) => Buffer.from(name).equals(bytes))?.[0];
      return memory.lookup(parent, original ? Buffer.from(original) : name, options);
    },
    async readdir(...args: Parameters<typeof memory.readdir>) {
      const page = await memory.readdir(...args);
      return { ...page, entries: page.entries.map(entry => ({ ...entry, name: names.get(Buffer.from(entry.name).toString()) ?? entry.name })) };
    },
  };
  const shell = new Shell({ fs, cwd: "/work" }).use(grepCommands()).use(egrepCommands()).use(fgrepCommands()).use(rgrepCommands());
  try {
    for (const command of ["grep", "egrep", "fgrep", "rgrep"]) {
      const result = await shell.exec(`${command} -rlZ hit .`);
      assert.equal(result.stderr, "", command);
      assert.equal(result.exitCode, 0, command);
      assert.deepEqual(Buffer.from(result.stdoutBytes), Buffer.from("Li9k/i9m/wAuL3BsYWluAA==", "base64"), command);
    }
  } finally { await shell.dispose(); }
});
