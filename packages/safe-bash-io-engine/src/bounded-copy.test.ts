import assert from "node:assert/strict";
import test from "node:test";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { resolveFusePath, writeFuseFile, renameFusePath } from "@poe-code/safe-fs/runtime-core";
import { copyCheckedSource } from "./commands/copy-source.js";

for (const fail of [false, true]) test(`retained copy bounds writes and releases handles on failure=${fail}`, async () => {
  const backing = createMemoryFuseFileSystem();
  const size = 4 * 1024 * 1024;
  await writeFuseFile(backing, "/source", new Uint8Array(size).fill(42));
  const core = backing;
  const expected = await resolveFusePath(core, "/source");
  let read = 0, written = 0, released = 0, pending = false;
  const fs = { ...core,
    async read(...args: Parameters<typeof core.read>) {
      assert.equal(pending, false);
      assert.equal(args[2], BigInt(read));
      assert.ok(read - written <= 65536);
      const bytes = await core.read(...args);
      read += bytes.length;
      return bytes;
    },
    async write(...args: Parameters<NonNullable<typeof core.write>>) {
      assert.ok(args[3].length <= 65536);
      assert.equal(args[3][0], 42);
      pending = true;
      await Promise.resolve();
      if (fail) throw new Error("sink failure");
      const count = await core.write!(args[0], args[1], args[2], args[3].subarray(0, 4096), args[4]);
      written += count;
      pending = false;
      return count;
    },
    async release(...args: Parameters<typeof core.release>) { released++; await core.release(...args); },
  };
  const context: CommandContext = { fs, signal: new AbortController().signal, command: "test",
    args: [], cwd: "/", env: {}, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} } };
  try {
    // A later path replacement must not switch the already inspected source.
    await renameFusePath(backing, "/source", "/moved");
    await writeFuseFile(backing, "/source", Uint8Array.of(9));
    const task = copyCheckedSource(context, "/source", "/target", expected, true);
    if (fail) await assert.rejects(task, /sink failure/);
    else { await task; assert.equal(written, size); }
    assert.equal(released, 2);
  } finally { await expected.forget(); await core.destroy(); }
});

for (const actualSize of [0, 2]) test(`descriptor copy rejects a changed source size of ${actualSize}`, async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/source", Uint8Array.of(7));
  const core = backing;
  const expected = await resolveFusePath(core, "/source");
  let released = 0;
  const fs = { ...core,
    async read(_ino: unknown, _fh: unknown, position: bigint) { return new Uint8Array(position ? 0 : actualSize); },
    async release(...args: Parameters<typeof core.release>) { released++; await core.release(...args); },
  };
  const context: CommandContext = { fs, signal: new AbortController().signal, command: "test",
    args: [], cwd: "/", env: {}, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} } };
  try {
    await assert.rejects(copyCheckedSource(context, "/source", "/target", expected, true), { code: "EBUSY" });
    assert.equal(released, 2);
  } finally { await expected.forget(); await core.destroy(); }
});
