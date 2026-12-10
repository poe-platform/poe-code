import assert from "node:assert/strict";
import { test } from "vitest";
import type { FuseRevision } from "../src/contracts/fuse.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { openFuseFile, resolveFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { resolveFuseIdentity } from "../src/fs/fuse-identity.js";

test("path traversal and open metadata do not consume unrelated mutation receipts", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/file", new TextEncoder().encode("value"));
    const options = { flag: "r" as const, signal: new AbortController().signal,
      get expected(): FuseRevision { throw new Error("unrelated destination receipt"); } };
    const resolved = await resolveFusePath(fs, "/file", options);
    await resolved.forget();
    const opened = await openFuseFile(fs, "/file", options);
    assert.equal(opened.attr.size, 5n);
    await opened.release();
  } finally { await fs.destroy(); }
});

test("identity metadata fallback does not consume a destination receipt", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const options = { signal: new AbortController().signal, get expected(): FuseRevision { throw new Error("unrelated destination receipt"); } };
    assert.equal(await resolveFuseIdentity({ ...fs }, fs.root, options), undefined);
  } finally { await fs.destroy(); }
});
