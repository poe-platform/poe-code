import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../safe-fs/src/fs/memory/index.js";
import { readFuseFile, readFuseFileStream, writeFuseFile } from "../../safe-fs/src/fs/fuse-runtime.js";
const bytes = (value: string) => new TextEncoder().encode(value);

test("whole-object sequential handles collect without granting seek or bypassing explicit limits", async () => {
  const raw = createMemoryFuseFileSystem();
  await writeFuseFile(raw, "/file", bytes("abcdef"));
  let reads = 0;
  const fs = { ...raw, async fileInfo() { return { seekable: false, appendPosition: false, wholeFile: true }; },
    async read(...args: Parameters<typeof raw.read>) { reads++; return raw.read(...args); },
  };
  try {
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes("abcdef"));
    await assert.rejects(readFuseFile(fs, "/file", { maxBytes: 5 }), { code: "EFBIG" });
    const before = reads;
    await assert.rejects(readFuseFileStream(fs, "/file", { start: 1 }).next(), { code: "ESPIPE" });
    assert.equal(reads, before);
    const unknown = { ...fs, async fileInfo() { return { seekable: false, appendPosition: false }; } };
    await assert.rejects(readFuseFile(unknown, "/file"), { code: "EFBIG" });
    assert.deepEqual(await readFuseFile(unknown, "/file", { maxBytes: 6 }), bytes("abcdef"));
  } finally { await raw.destroy(); }
});
