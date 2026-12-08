import assert from "node:assert/strict";
import test from "node:test";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { resolveFusePath } from "@poe-code/safe-fs/runtime-core";
import { compareCopyIdentity, compareObservedEntries } from "./filesystem-identity.js";

test("file identity uses retained inode tokens and preserves unknown between filesystem views", async () => {
  const backing = new MemoryFileSystem();
  await backing.writeFile("/first", Uint8Array.of(1));
  await backing.link("/first", "/alias");
  await backing.writeFile("/other", Uint8Array.of(1));
  const fs = backing.fuse!;
  const first = await resolveFusePath(fs, "/first");
  const alias = await resolveFusePath(fs, "/alias");
  const other = await resolveFusePath(fs, "/other");
  try {
    assert.equal(await compareCopyIdentity(fs, first, alias), "same");
    assert.equal(await compareCopyIdentity(fs, first, other), "distinct");
    assert.equal(await compareObservedEntries(fs, "/first", fs, "/alias"), "same");
    assert.equal(await compareObservedEntries(fs, "/first", { ...fs }, "/alias"), "unknown");
    await assert.rejects(compareObservedEntries(fs, "/first", fs, "/missing"), { code: "ENOENT" });
  } finally { await first.forget(); await alias.forget(); await other.forget(); await fs.destroy(); }
});
