import { writeFuseFile, readFuseFile, readFuseDirectory, linkFusePath, statFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type FuseFileSystem } from "safe-bash-contracts";
import { createApplyPatchCommand } from "./index.js";
import { defaultStorageCacheBytes, PagedStorage } from "@poe-code/safe-fs/storage";
import { limitDocumentCache } from "./helpers.test-support.js";

for (const pages of [undefined, 2]) test(`many live targets share a fixed aggregate document cache: ${pages ?? "default"}`, async t => {
  if (pages !== undefined) limitDocumentCache(t, pages);
  const fs = createMemoryFuseFileSystem();
  const block = new Uint8Array(32768).fill(120);
  let patch = "*** Begin Patch\n";
  for (let index = 0; index < 40; index++) {
    await writeFuseFile(fs, `/file${index}`, { async *[Symbol.asyncIterator]() {
      yield block; yield new TextEncoder().encode("\nold\n");
    } });
    patch += `*** Update File: /file${index}\n@@\n-old\n+new\n`;
  }
  patch += "*** End Patch\n";
  const stores = new Set<PagedStorage>();
  let documentPeak = 0, metadataPeak = 0;
  const resident = (shared: boolean) => [...stores].filter(storage => !!Reflect.get(storage, "cache") === shared)
    .reduce((sum, storage) => sum + (Reflect.get(storage, "pages") as Map<unknown, unknown>).size * Reflect.get(storage, "pageBytes"), 0);
  for (const key of ["read", "write"] as const) {
    const original = PagedStorage.prototype[key];
    t.mock.method(PagedStorage.prototype, key, async function(this: PagedStorage, ...args: unknown[]) {
      stores.add(this);
      const result = await Reflect.apply(original, this, args);
      documentPeak = Math.max(documentPeak, resident(true));
      metadataPeak = Math.max(metadataPeak, resident(false));
      return result;
    });
  }
  let diagnostic = "", summary = "";
  const result = await createApplyPatchCommand().execute({
    command: "apply_patch", args: [], cwd: "/", env: {}, fs: fs,
    stdin: toByteSource(patch), signal: new AbortController().signal,
    stdout: { async write(bytes) { assert.ok(bytes.length <= 16384); await Promise.resolve(); summary += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, diagnostic);
  assert.equal([...stores].filter(storage => Reflect.get(storage, "cache")).length, 40 * 3 + 3,
    "original bytes and index plus replacement bytes per target, patch bytes and index, and summary");
  const documentBytes = pages === undefined ? defaultStorageCacheBytes : pages * 16384;
  assert.equal(new Set([...stores].map(storage => Reflect.get(storage, "cache")).filter(Boolean)).size, 1,
    "all documents and the summary must share one cache");
  assert.ok(documentPeak <= documentBytes, `shared resident pages grew to ${documentPeak} bytes`);
  assert.ok(metadataPeak <= defaultStorageCacheBytes, `metadata resident pages grew to ${metadataPeak} bytes`);
  assert.equal(resident(true) + resident(false), 0);
  assert.equal(summary, "Success. Updated the following files:\n" + Array.from({ length: 40 }, (_, index) => `M /file${index}\n`).join(""));
  for (let index = 0; index < 40; index++) {
    assert.equal(new TextDecoder().decode((await readFuseFile(fs, `/file${index}`)).subarray(-5)), "\nnew\n");
  }
  assert.equal((await readFuseDirectory(fs, "/")).length, 40);
});

for (const failure of ["none", "write", "cancel"] as const) test(`target processing uses bounded reads and conditional streamed output: failure=${failure}`, async t => {
  limitDocumentCache(t, 2);
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const block = new Uint8Array(16384).fill(120);
  block[8191] = 0;
  await writeFuseFile(fs, "/file", { async *[Symbol.asyncIterator]() {
    for (let index = 0; index < 32; index++) yield block;
    yield new TextEncoder().encode("\nold\n");
  } });
  let opens = 0, closes = 0, publications = 0, supplied = 0, storage = 0;
  const scratch = new Set<typeof target.ino>();
  let retired = 0;
  const backing = fs;
  const target = await backing.lookup(backing.root, new TextEncoder().encode("file"));
  const view: FuseFileSystem = {
    ...backing,
    async createAnonymous(...args) {
      const entry = await backing.createAnonymous!(...args);
      storage++; scratch.add(entry.ino); return entry;
    },
    async open(...args) { if (args[0] === target.ino) opens++; return backing.open(...args); },
    async release(...args) {
      if (args[0] === target.ino) closes++;
      if (scratch.delete(args[0])) retired++;
      return backing.release(...args);
    },
    async read(...args) { assert.ok(args[3] <= 16384); return backing.read(...args); },
    async publish(parent, name, source, options) {
      const streamed = { async *[Symbol.asyncIterator]() {
        for await (const chunk of source) {
          assert.ok(chunk.length <= 16384);
          if (++supplied === 3 && failure === "write") throw new Error("publication source failed");
          if (supplied === 3 && failure === "cancel") controller.abort(new Error("publication source failed"));
          await Promise.resolve(); yield chunk;
        }
      } };
      const entry = await backing.publish!(parent, name, streamed, options);
      publications++; return entry;
    },
  };
  let diagnostic = "";
  const operation = Promise.resolve(createApplyPatchCommand().execute({
    command: "apply_patch", args: [], cwd: "/", env: {}, fs: view,
    stdin: toByteSource("*** Begin Patch\n*** Update File: /file\n@@\n-old\n+new\n*** End Patch\n"),
    signal: controller.signal,
    stdout: { async write() {} }, stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } },
  }));
  if (failure !== "none") await assert.rejects(operation, /publication source failed/u);
  else assert.equal((await operation).exitCode, 0, diagnostic);
  assert.equal(publications, failure !== "none" ? 0 : 1);
  assert.ok(storage >= 2, "input and replacement must spill through the injected backend");
  assert.equal(retired, storage, "all scratch handles must be released");
  assert.ok(opens >= 2); assert.equal(closes, opens);
  const result = await readFuseFile(fs, "/file");
  assert.equal(result.length, 32 * 16384 + 5);
  assert.ok(result.subarray(0, -5).every((byte, index) => byte === (index % 16384 === 8191 ? 0 : 120)));
  assert.equal(new TextDecoder().decode(result.subarray(-5)), failure !== "none" ? "\nold\n" : "\nnew\n");
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["file"]);
  await backing.forget(target.ino, 1);
});

test("staged updates preserve hardlink identity and mode", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new TextEncoder().encode("old\n"), { mode: 0o640 });
  await linkFusePath(fs, "/file", "/alias");
  const before = await statFusePath(fs, "/file");
  let diagnostic = "";
  const result = await createApplyPatchCommand().execute({
    command: "apply_patch", args: [], cwd: "/", env: {}, fs: fs,
    stdin: toByteSource("*** Begin Patch\n*** Update File: /file\n@@\n-old\n+new\n*** End Patch\n"),
    signal: new AbortController().signal, stdout: { async write() {} },
    stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, diagnostic);
  const after = await statFusePath(fs, "/file");
  assert.equal(after.ino, before.ino); assert.equal(after.mode, before.mode);
  assert.equal(after.nlink, 2n);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/alias")), "new\n");
});

test("retained target version changes reject before staging publication", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new TextEncoder().encode("old\n"));
  let closed = 0, publications = 0;
  const backing = fs;
  const target = await backing.lookup(backing.root, new TextEncoder().encode("file"));
  const view: FuseFileSystem = { ...backing,
    async read(...args) {
      const bytes = await backing.read(...args);
      if (args[0] === target.ino) await writeFuseFile(fs, "/file", new TextEncoder().encode("external\n"));
      return bytes;
    },
    async release(...args) { if (args[0] === target.ino) closed++; return backing.release(...args); },
    async publish(...args) { publications++; return backing.publish!(...args); },
  };
  let diagnostic = "";
  const result = await createApplyPatchCommand().execute({
    command: "apply_patch", args: [], cwd: "/", env: {}, fs: view,
    stdin: toByteSource("*** Begin Patch\n*** Update File: /file\n@@\n-old\n+new\n*** End Patch\n"),
    signal: new AbortController().signal,
    stdout: { async write() { assert.fail("changed input must not publish success"); } },
    stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 1); assert.match(diagnostic, /target changed while reading/u);
  assert.equal(closed, 1); assert.equal(publications, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/file")), "external\n");
  await backing.forget(target.ino, 1);
});
