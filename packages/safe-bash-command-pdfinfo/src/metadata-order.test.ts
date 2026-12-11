import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileHandle, FuseFileSystem } from "@poe-code/safe-fs/contracts";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfFileSource } from "@poe-code/pdf-ast";
import { sortMetadataIndices } from "./metadata-order.js";

for (const limits of [undefined, { chunkBytes: 64, cacheBytes: 128 }]) it(`sorts stable metadata through bounded runs with ${limits ? "small explicit" : "inherited"} source budgets`, async t => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/tmp");
  const fromStream = PdfFileSource.fromStream;
  const probe = await fromStream(fs, "/tmp", [], limits);
  const chunkBytes = probe.chunkBytes;
  await probe.close();
  let staged = 0;
  t.mock.method(PdfFileSource, "fromStream", async (...args: Parameters<typeof fromStream>) => {
    assert.equal(args[3]?.cacheBytes, undefined);
    assert.equal(args[3]?.chunkBytes, undefined);
    staged++;
    return fromStream(args[0], args[1], args[2], { ...limits, ...args[3] });
  });
  let largestWrite = 0, maxFiles = 0;
  const live = new Set<FuseFileHandle>();
  const backed = new Proxy(fs, { get(target, key) {
    if (key === "readFile" || key === "writeFile") return async () => { throw new Error("payload-wide I/O forbidden"); };
    if (key === "createAnonymous") return async (...args: Parameters<NonNullable<FuseFileSystem["createAnonymous"]>>) => {
      const entry = await target.createAnonymous!(...args); live.add(entry.fh); maxFiles = Math.max(maxFiles, live.size); return entry;
    };
    if (key === "write") return async (...args: Parameters<NonNullable<FuseFileSystem["write"]>>) => {
      largestWrite = Math.max(largestWrite, args[3].length); return target.write!(...args);
    };
    if (key === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => {
      await target.release(...args); live.delete(args[1]);
    };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  } });
  const count = 4096;
  const compare = (a: number, b: number) => String(a % 137).localeCompare(String(b % 137));
  const expected = Array.from({ length: count }, (_, i) => i).sort(compare);
  async function* indices() { for (let i = 0; i < count; i++) yield i; }
  const actual: number[] = [];
  for await (const index of sortMetadataIndices(indices(), compare, { fs:backed, directory: "/tmp" })) actual.push(index);
  assert.deepEqual(actual, expected); assert.equal(largestWrite, Math.min(count * 8, chunkBytes)); assert.ok(staged > 1); assert.ok(maxFiles > 0 && maxFiles <= 10); assert.equal(live.size, 0);
  assert.deepEqual(await readFuseDirectory(fs, "/tmp"), []);
});

it("cleans sort runs on early return and preserves producer failure", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/tmp"); const storage = { fs:fs, directory: "/tmp" };
  const failure = new Error("metadata lookup failure");
  async function* indices(fail = false) { for (let i = 300; i >= 0; i--) yield i; if (fail) throw failure; }
  for await (const index of sortMetadataIndices(indices(), (a, b) => a - b, storage)) { assert.equal(index, 0); break; }
  assert.deepEqual(await readFuseDirectory(fs, "/tmp"), []);
  await assert.rejects(async () => { for await (const ignored of sortMetadataIndices(indices(true), (a, b) => a - b, storage)) { /* Consume the failed producer. */ } }, error => error === failure);
  assert.deepEqual(await readFuseDirectory(fs, "/tmp"), []);
});

it("allows timer cancellation during a fast metadata producer and removes all runs", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/tmp");
  const controller = new AbortController(); const failure = new Error("cancel metadata sort"); let produced = 0;
  const timer = setTimeout(() => controller.abort(failure), 0);
  async function* input() { for (let i = 0; i < 10000; i++) { produced++; yield i; } }
  try {
    await assert.rejects(async () => {
      for await (const ignored of sortMetadataIndices(input(), (a, b) => b - a, { fs:fs, directory: "/tmp" }, controller.signal)) { /* Consume sorted indices. */ }
    }, error => error === failure);
    assert.ok(produced < 10000); assert.deepEqual(await readFuseDirectory(fs, "/tmp"), []);
  } finally { clearTimeout(timer); }
});

for (const mode of ["compare failure", "cancellation"] as const) {
  it(`closes every staged source after merge ${mode}`, async () => {
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/tmp");
    const controller = new AbortController(), failure = new Error(mode);
    const live = new Set<FuseFileHandle>();
    const backed = new Proxy(fs, { get(target, key) {
      if (key === "createAnonymous") return async (...args: Parameters<NonNullable<FuseFileSystem["createAnonymous"]>>) => {
        const file = await target.createAnonymous!(...args); live.add(file.fh); return file;
      };
      if (key === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => {
        await target.release(...args); live.delete(args[1]);
      };
      const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    } });
    let merging = false;
    async function* indices() { for (let i = 0; i < 128; i++) yield i; }
    await assert.rejects(async () => {
      for await (const ignored of sortMetadataIndices(indices(), (a, b) => {
        if (a < 64 && b >= 64) {
          merging = true;
          assert.equal(live.size, 3);
          if (mode === "cancellation") controller.abort(failure);
          else throw failure;
        }
        return a - b;
      }, { fs: backed, directory: "/tmp" }, controller.signal)) { /* Consume the failed merge. */ }
    }, error => error === failure);
    assert.ok(merging); assert.equal(live.size, 0);
    assert.deepEqual(await readFuseDirectory(fs, "/tmp"), []);
  });
}
