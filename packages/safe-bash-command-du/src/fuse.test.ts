import { mkdirFusePath, writeFuseFile, linkFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { run } from "./test-helpers.js";

test("du counts exact native sizes beyond Number precision and deduplicates aliases", async () => {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, "/tree");
  await writeFuseFile(memory, "/tree/file", new Uint8Array());
  await linkFusePath(memory, "/tree/file", "/tree/alias");
  const core = memory;
  const fs = { ...core, async lookup(...args: Parameters<typeof core.lookup>) {
    const entry = await core.lookup(...args);
    return entry.attr.type === "file" ? { ...entry, attr: { ...entry.attr, size: 9007199254740993n } } : entry;
  } };
  try {
    const result = await run(["-bc", "tree", "tree"], {}, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "9007199254740993\ttree\n9007199254740993\ttotal\n");
  } finally { await core.destroy(); }
});
