import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile, type FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { toByteSource } from "safe-bash-contracts";
import { createApplyPatchCommand, createApplyPatchCommands } from "./index.js";
import { fixture, run } from "./helpers.test-support.js";

for (const suffix of [32, 320]) test(`patch line admission stops before draining ${suffix} chunks`, async t => {
  const fs = createMemoryFuseFileSystem();
  const encoder = new TextEncoder();
  let reads = 0, returned = false, publications = 0, diagnostic = "", staged = 0;
  const stores = new Set<PagedStorage>(), closed = new Set<PagedStorage>();
  const append = PagedStorage.prototype.append, close = PagedStorage.prototype.close;
  t.mock.method(PagedStorage.prototype, "append", async function(this: PagedStorage, bytes: Uint8Array) {
    stores.add(this); staged += bytes.length; return append.call(this, bytes);
  });
  t.mock.method(PagedStorage.prototype, "close", async function(this: PagedStorage) {
    closed.add(this); return close.call(this);
  });
  const view: FuseFileSystem = { ...fs, async publish(...args) { publications++; return fs.publish!(...args); } };
  const header = encoder.encode("*** Begin Patch\n*** Add File: /file\n");
  const result = await createApplyPatchCommand({ limits: { maxLines: 4 } }).execute({
    command: "apply_patch", args: [], cwd: "/", env: {}, fs: view, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {
      try {
        reads++; yield header;
        for (let i = 0; i < suffix; i++) { reads++; yield encoder.encode("+x\n".repeat(8)); }
        reads++; yield encoder.encode("*** End Patch\n");
      } finally { returned = true; }
    } },
    stdout: { async write() { assert.fail("must not publish success"); } },
    stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(diagnostic, "apply_patch: maxLines limit exceeded\n");
  assert.equal(returned, true);
  assert.equal(publications, 0);
  assert.ok(stores.size > 0);
  for (const store of stores) assert.ok(closed.has(store), "admitted storage must close");
  assert.equal(reads, 2, "reject in the first excessive block");
  assert.ok(staged <= header.length + 24 + 4 * 12, `staged ${staged} bytes`);
});

for (const ending of ["\n", "\r", "\r\n"]) test(`target line admission stops retained reads with ${JSON.stringify(ending)}`, async t => {
  const fs = createMemoryFuseFileSystem();
  const encoder = new TextEncoder();
  await writeFuseFile(fs, "/file", encoder.encode(("x" + ending).repeat(256)));
  const target = await fs.lookup(fs.root, encoder.encode("file"));
  let reads = 0, released = 0, publications = 0, diagnostic = "";
  const stores = new Set<PagedStorage>(), closed = new Set<PagedStorage>();
  const append = PagedStorage.prototype.append, close = PagedStorage.prototype.close;
  t.mock.method(PagedStorage.prototype, "append", async function(this: PagedStorage, bytes: Uint8Array) {
    stores.add(this); return append.call(this, bytes);
  });
  t.mock.method(PagedStorage.prototype, "close", async function(this: PagedStorage) {
    closed.add(this); return close.call(this);
  });
  const view: FuseFileSystem = { ...fs,
    async read(ino, handle, position, length, options) {
      if (ino === target.ino) { reads++; length = Math.min(length, 8 * (1 + ending.length)); }
      return fs.read(ino, handle, position, length, options);
    },
    async release(...args) { if (args[0] === target.ino) released++; return fs.release(...args); },
    async publish(...args) { publications++; return fs.publish!(...args); },
  };
  const result = await createApplyPatchCommand({ limits: { maxLines: 8 } }).execute({
    command: "apply_patch", args: [], cwd: "/", env: {}, fs: view, signal: new AbortController().signal,
    stdin: toByteSource("*** Begin Patch\n*** Update File: /file\n@@\n-x\n+y\n*** End Patch\n"),
    stdout: { async write() { assert.fail("must not publish success"); } },
    stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(diagnostic, "apply_patch: maxLines limit exceeded\n");
  assert.equal(publications, 0);
  assert.equal(released, 1);
  for (const store of stores) assert.ok(closed.has(store));
  assert.equal(reads, 1, "target must stop in the first excessive block");
  await fs.forget(target.ino, 1);
});

for (const chunkSize of [1, 16384]) test(`exact patch budget trims Unicode whitespace across ${chunkSize}-byte blocks`, async () => {
  const fs = createMemoryFuseFileSystem();
  const padding = " \n\ufeff\u2003\r\n\u2028";
  const bytes = new TextEncoder().encode(padding + "*** Begin Patch\n*** Add File: /file\n+x\n*** End Patch" + padding);
  let diagnostic = "";
  const result = await createApplyPatchCommand({ limits: { maxLines: 4 } }).execute({
    command: "apply_patch", args: [], cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() { for (let i = 0; i < bytes.length; i += chunkSize) yield bytes.subarray(i, i + chunkSize); } },
    stdout: { async write() {} }, stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, diagnostic);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/file")), "x\n");
});

test("target snapshots share the remaining line budget without charging replacements", async () => {
  for (const maxLines of [12, 13]) {
    const fs = await fixture({ first: "x\n", second: "x\nx\n" });
    const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands({ limits: { maxLines } }),
      stdin: "*** Begin Patch\n*** Update File: first\n@@\n-x\n+y\n*** Update File: second\n@@\n-x\n+y\n*** End Patch\n" });
    assert.equal(result.exitCode, maxLines === 13 ? 0 : 1, result.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/first")), maxLines === 13 ? "y\n" : "x\n");
  }
});

for (const target of ["x\nx\n", "x\rx\r", "x\r\nx\r\n", "x\r\nx"]) test(`exact target budget handles one-byte reads: ${JSON.stringify(target)}`, async () => {
  const fs = await fixture({ file: target });
  const view: FuseFileSystem = { ...fs, async read(ino, handle, position, length, options) {
    return fs.read(ino, handle, position, Math.min(length, 1), options);
  } };
  const result = await run("apply_patch", [], { fs: view, commands: createApplyPatchCommands({ limits: { maxLines: 8 } }),
    stdin: "*** Begin Patch\n*** Update File: file\n@@\n-x\n+y\n*** End Patch\n" });
  assert.equal(result.exitCode, 0, result.stderr);
});

for (const stop of ["maxWork", "cancel"] as const) test(`finite line admission preserves ${stop} during whitespace`, async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const reason = new Error("cancel line admission");
  let returned = false, reads = 0, diagnostic = "";
  const operation = Promise.resolve(createApplyPatchCommand({ limits: { maxLines: 4, maxWork: stop === "maxWork" ? 32 : Infinity } }).execute({
    command: "apply_patch", args: [], cwd: "/", env: {}, fs, signal: controller.signal,
    stdin: { async *[Symbol.asyncIterator]() {
      try {
        reads++;
        if (stop === "cancel") controller.abort(reason);
        yield new TextEncoder().encode(" \n".repeat(64));
        reads++;
        yield new TextEncoder().encode("*** Begin Patch\n*** Add File: /file\n+x\n*** End Patch\n");
      } finally { returned = true; }
    } },
    stdout: { async write() { assert.fail("must not publish success"); } },
    stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } },
  }));
  if (stop === "cancel") await assert.rejects(operation, error => error === reason);
  else {
    assert.equal((await operation).exitCode, 1);
    assert.equal(diagnostic, "apply_patch: maxWork limit exceeded\n");
  }
  assert.equal(reads, 1);
  assert.equal(returned, true);
});
