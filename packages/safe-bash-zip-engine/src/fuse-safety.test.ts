import assert from "node:assert/strict";
import test from "node:test";
import { MemoryFileSystem } from "../../safe-fs/src/fs/memory/index.js";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { DEFAULT_ARCHIVE_LIMITS } from "safe-bash-io-engine/commands/archive/internal";
import { openZipSource, ZipScope } from "./zip/safety.js";

test("ZIP ranges reject mutation of their retained inode after rename and replacement", async () => {
  const backing = new MemoryFileSystem();
  await backing.writeFile("/archive", Uint8Array.of(1, 2, 3));
  const fs = backing.fuse!;
  const context: CommandContext = { fs, command: "zip", args: [], env: {}, cwd: "/",
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} } };
  const scope = new ZipScope(context, DEFAULT_ARCHIVE_LIMITS);
  try {
    const file = await openZipSource(scope, "/archive");
    assert.deepEqual(await file.source.read(1, 2), Uint8Array.of(2, 3));
    await backing.rename("/archive", "/moved");
    await backing.writeFile("/archive", Uint8Array.of(9));
    await assert.rejects(file.source.read(1, 2), /archive changed/);
    await file.close();
    await assert.rejects(file.source.read(0, 1), /closed/);
  } finally { await scope.close(); await fs.destroy(); }
});
