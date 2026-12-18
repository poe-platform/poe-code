import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { installCommands } from "../../src/commands/install/index.js";

test("bundled install yields during backup enumeration before changing the destination", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/source", Uint8Array.of(1));
  await writeFuseFile(fs, "/target", Uint8Array.of(9));
  const controller = new AbortController(), reason = new Error("stop backup enumeration");
  let entries = 0, releases = 0, mutations = 0, turn: ReturnType<typeof setImmediate> | undefined;
  const host = { ...fs,
    async readdir(...args: Parameters<typeof fs.readdir>) {
      if (args[3] === 0) return { entries: [], eof: false };
      if (!entries) turn = setImmediate(() => controller.abort(reason));
      entries++;
      return { entries: [{ name: Uint8Array.of(120), type: "file" as const, nextOffset: BigInt(entries) }], eof: entries === 2048 };
    },
    async releasedir(...args: Parameters<typeof fs.releasedir>) { releases++; await fs.releasedir(...args); },
    async rename(...args: Parameters<NonNullable<typeof fs.rename>>) { mutations++; await fs.rename!(...args); },
    async create(...args: Parameters<NonNullable<typeof fs.create>>) { mutations++; return fs.create!(...args); },
  };
  const shell = new Shell({ fs: host }).use(installCommands());
  try {
    await assert.rejects(shell.exec("install --backup=numbered /source /target", { signal: controller.signal }), error => error === reason);
    assert.ok(entries > 0 && entries < 2048, `scanned ${entries} entries`);
    assert.equal(releases, 1);
    assert.equal(mutations, 0);
    assert.deepEqual(await readFuseFile(fs, "/target"), Uint8Array.of(9));
  } finally {
    clearImmediate(turn);
    await shell.dispose();
  }
});
