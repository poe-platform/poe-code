import assert from "node:assert/strict";
import test from "node:test";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createArchiveScratchFactory } from "./commands/archive/scratch.js";
import { DEFAULT_ARCHIVE_LIMITS } from "./commands/archive/internal.js";

test("archive scratch owns anonymous inode storage through sealing and close", async () => {
  const backing = createMemoryFuseFileSystem();
  const core = backing;
  let releases = 0;
  const fs = { ...core, async release(...args: Parameters<typeof core.release>) {
    releases++; await core.release(...args);
  } };
  const context: CommandContext = { fs, signal: new AbortController().signal, command: "test",
    args: [], cwd: "/", env: {}, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} } };
  const factory = createArchiveScratchFactory({ context, limits: { ...DEFAULT_ARCHIVE_LIMITS, maxBufferedFileBytes: 1 },
    async operation(action) { return action(); } }, "/");
  try {
    const spool = await factory();
    await spool.append(Uint8Array.of(1, 2, 3));
    await spool.append(Uint8Array.of(4));
    const source = await spool.finish();
    assert.equal(source.size, 4);
    assert.deepEqual(await source.read(1, 2), Uint8Array.of(2, 3));
    await assert.rejects(spool.append(Uint8Array.of(9)), /sealed/);
    assert.deepEqual(await readFuseDirectory(backing, "/"), []);
    await spool.close();
    await factory.close();
    assert.equal(releases, 1);
    await assert.rejects(source.read(0, 1));
  } finally { await factory.close(); await core.destroy(); }
});
