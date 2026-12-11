import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { defaultStorageCacheBytes, PagedStorage } from "@poe-code/safe-fs/storage";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { IndexedDocument } from "safe-bash-diff-engine/document";
import { PatchMetadata } from "./metadata.js";
import { settings } from "./options.js";
import { Work } from "./shared.js";

for (const kind of ["documents", "metadata"] as const) test(`${kind} inherit the SafeFS byte budget and release spilled storage`, async t => {
  const fs = createMemoryFuseFileSystem();
  const context: CommandContext = { command: "apply_patch", args: [], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} } };
  const work = new Work(context, settings({}));
  const document = new IndexedDocument(work);
  const metadata = new PatchMetadata(document, work);
  const storage: PagedStorage = kind === "documents" ? new PagedStorage(context, undefined, work.documentCache)
    : Reflect.get(metadata, "storage");
  const open = t.mock.method(fs as Required<typeof fs>, "createAnonymous");
  const release = t.mock.method(fs, "release");
  try {
    await storage.append(new Uint8Array(defaultStorageCacheBytes - 8).fill(37));
    assert.equal(open.mock.callCount(), 0, "omitted capacities must use the whole shared default");
    await storage.append(new Uint8Array([42]));
    assert.equal(open.mock.callCount(), 1, "the effective byte budget must still enforce spilling");
    assert.deepEqual(await storage.read(8, 1), new Uint8Array([37]));
    assert.deepEqual(await storage.read(defaultStorageCacheBytes, 1), new Uint8Array([42]));
    assert.ok(work.documentCache.residentBytes <= defaultStorageCacheBytes);
  } finally { await storage.close(); await metadata.close(); await document.close(); work.close(); }
  assert.equal(release.mock.callCount(), open.mock.callCount());
  assert.equal(work.documentCache.residentBytes, 0);
});
