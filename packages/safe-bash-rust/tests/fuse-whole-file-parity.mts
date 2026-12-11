import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../safe-fs/src/fs/memory/index.js";
import { readFuseFile, readFuseFileStream, writeFuseFile } from "../../safe-fs/src/fs/fuse-runtime.js";
import { FsError } from "../../safe-fs/src/contracts/errors.js";
const bytes = (value: string) => new TextEncoder().encode(value);

test("whole-object sequential handles collect without granting seek or bypassing explicit limits", async () => {
  const raw = createMemoryFuseFileSystem();
  await writeFuseFile(raw, "/file", bytes("abcdef"));
  let reads = 0;
  const fs = { ...raw, async fileInfo() { return { seekable: false, appendPosition: false, wholeFile: true }; },
    async readAll() { throw new FsError("ENOTSUP"); },
    async readChild() { throw new FsError("ENOTSUP"); },
    async openReadRange() { throw new FsError("ENOTSUP"); },
    async openSnapshot() { throw new FsError("ENOTSUP"); },
    async read(...args: Parameters<typeof raw.read>) { reads++; return raw.read(...args); },
  };
  try {
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes("abcdef"));
    await assert.rejects(readFuseFile(fs, "/file", { maxBytes: 5 }), { code: "EFBIG" });
    const before = reads;
    const range = readFuseFileStream(fs, "/file", { start: 1 });
    assert.deepEqual((await range.next()).value, bytes("bcdef"));
    await range.return(undefined);
    assert.ok(reads > before);
    const unknown = { ...fs, async fileInfo() { return { seekable: false, appendPosition: false }; } };
    await assert.rejects(readFuseFile(unknown, "/file"), { code: "EFBIG" });
    assert.deepEqual(await readFuseFile(unknown, "/file", { maxBytes: 6 }), bytes("abcdef"));
  } finally { await raw.destroy(); }
});


test("completed range finishes before late cancellation", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", bytes("abc"));
  const cancel = new AbortController();
  const stream = readFuseFileStream(fs, "/file", { endExclusive: 3, signal: cancel.signal });
  assert.deepEqual((await stream.next()).value, bytes("abc"));
  cancel.abort();
  assert.equal((await stream.next()).done, true);
  await fs.destroy();
});

for (const operation of ["open", "getattr"] as const) test(`stream ${operation} failure precedes concurrent cancellation`, async () => {
  const raw = createMemoryFuseFileSystem();
  await writeFuseFile(raw, "/file", bytes("abc"));
  const cancel = new AbortController();
  const primary = Object.assign(new Error("admission failed"), { code: "EIO" });
  let releases = 0;
  const fs = { ...raw,
    async openReadRange() { throw new FsError("ENOTSUP"); },
    async openSnapshot() { throw new FsError("ENOTSUP"); },
    async open(...args: Parameters<typeof raw.open>) {
      if (operation === "open") { cancel.abort(); throw primary; }
      return raw.open(...args);
    },
    async getattr(...args: Parameters<typeof raw.getattr>) {
      if (operation === "getattr" && args[1] !== undefined) { cancel.abort(); throw primary; }
      return raw.getattr(...args);
    },
    async release(...args: Parameters<typeof raw.release>) { releases++; return raw.release(...args); },
  };
  await assert.rejects(readFuseFileStream(fs, "/file", { signal: cancel.signal }).next(), (error) => error === primary);
  assert.equal(releases, operation === "getattr" ? 1 : 0);
  await raw.destroy();
});
