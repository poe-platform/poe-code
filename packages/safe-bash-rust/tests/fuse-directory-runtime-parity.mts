import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../safe-fs/src/fs/memory/index.js";
import { iterateFuseDirectory, readFuseDirectory, writeFuseFile } from "../../safe-fs/src/fs/fuse-runtime.js";
import { mkdirFusePath, renameFusePath } from "../../safe-fs/src/fs/fuse-path-mutations.js";
const bytes = (name: string) => new TextEncoder().encode(name);
const page = (names: [Uint8Array, bigint][], eof: boolean) => ({ entries: names.map(([name, nextOffset]) => ({ name, type: "file" as const, nextOffset })), eof });
async function setup(pages: ReturnType<typeof page>[]) {
  const raw = createMemoryFuseFileSystem();
  await mkdirFusePath(raw, "/dir");
  const requests: [bigint, number][] = [];
  let releases = 0, forgets = 0;
  const fs = { ...raw,
    async readdir(_ino: Parameters<typeof raw.readdir>[0], _dh: Parameters<typeof raw.readdir>[1], offset: bigint, maximum: number) { requests.push([offset, maximum]); return pages.shift()!; },
    async releasedir(...args: Parameters<typeof raw.releasedir>) { releases++; return raw.releasedir(...args); },
    async forget(...args: Parameters<typeof raw.forget>) { forgets++; return raw.forget(...args); },
  };
  return { raw, fs, requests, counts: () => [releases, forgets] };
}
test("retained directory enumeration survives rename and replacement", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/dir");
  for (let i = 0; i < 140; i++) await writeFuseFile(fs, `/dir/${String(i).padStart(3, "0")}`, new Uint8Array());
  const stream = iterateFuseDirectory(fs, "/dir");
  assert.deepEqual((await stream.next()).value?.name, bytes("000"));
  await renameFusePath(fs, "/dir", "/moved");
  await mkdirFusePath(fs, "/dir");
  await writeFuseFile(fs, "/dir/foreign", new Uint8Array());
  const names: Uint8Array[] = [];
  for await (const entry of stream) names.push(entry.name);
  assert.equal(names.length, 139);
  assert.deepEqual(names.at(-1), bytes("139"));
  await fs.destroy();
});
test("opaque cookies are not assumed monotone and pages are pulled incrementally", async () => {
  const s = await setup([page([[bytes("a"), 0xffffffffffffffffn], [bytes("b"), 2n]], false), page([[bytes("c"), 1n]], true)]);
  const stream = iterateFuseDirectory(s.fs, "/dir");
  assert.deepEqual(s.requests, []);
  await stream.next(); await stream.next();
  assert.equal(s.requests.length, 1);
  assert.deepEqual((await stream.next()).value?.name, bytes("c"));
  assert.equal((await stream.next()).done, true);
  assert.deepEqual(s.requests, [[0n, 128], [2n, 128]]);
  assert.deepEqual(s.counts(), [1, 1]);
  await s.raw.destroy();
});
for (const [maxEntries, maxBytes, outcome] of [[1, undefined, "EFBIG"], [undefined, 1, "EFBIG"], [2, 2, "ok"]] as const) {
  test(`directory caps entries=${maxEntries} bytes=${maxBytes}`, async () => {
    const s = await setup([page([[bytes("a"), 1n], [new Uint8Array([255]), 2n]], true)]);
    const collect = async () => { const result = []; for await (const entry of iterateFuseDirectory(s.fs, "/dir", { maxEntries, maxBytes })) result.push(entry); return result; };
    if (outcome === "ok") assert.equal((await collect()).length, 2);
    else await assert.rejects(collect(), { code: outcome });
    assert.deepEqual(s.counts(), [1, 1]);
    await s.raw.destroy();
  });
}
test("zero entry cap probes once and accepts empty directories", async () => {
  const s = await setup([page([], true)]);
  assert.deepEqual(await readFuseDirectory(s.fs, "/dir", { maxEntries: 0 }), []);
  assert.deepEqual(s.requests, [[0n, 1]]);
  await s.raw.destroy();
});
const invalidPages = [
  ...["", ".", "..", "a/b", "a\0"].map(name => [page([[bytes(name), 1n]], true)]),
  [page([[bytes("a"), 0n]], true)], [page([], false)],
  [page([[bytes("a"), 1n], [bytes("b"), 1n]], true)],
  [page([[bytes("a"), 1n], [bytes("b"), 2n], [bytes("c"), 1n], [bytes("d"), 2n]], true)],
  [page(Array.from({length: 129}, () => [bytes("a"), 1n]), true)],
];
for (let i = 0; i < invalidPages.length; i++) test(`malformed directory page ${i}`, async () => {
  const s = await setup(invalidPages[i]);
  await assert.rejects(readFuseDirectory(s.fs, "/dir"), { code: "EIO" });
  assert.deepEqual(s.counts(), [1, 1]);
  await s.raw.destroy();
});
test("early return retires handle and lookup", async () => {
  const s = await setup([page([[bytes("a"), 1n]], false)]);
  const stream = iterateFuseDirectory(s.fs, "/dir");
  await stream.next(); await stream.return(undefined);
  assert.deepEqual(s.counts(), [1, 1]);
  await s.raw.destroy();
});
test("cancellation after a page read retires handle and lookup", async () => {
  const s = await setup([page([[bytes("a"), 1n]], true)]);
  const cancel = new AbortController();
  const fs = { ...s.fs, async readdir(...args: Parameters<typeof s.fs.readdir>) { const result = await s.fs.readdir(...args); cancel.abort(); return result; } };
  await assert.rejects(readFuseDirectory(fs, "/dir", { signal: cancel.signal }), { name: "AbortError" });
  assert.deepEqual(s.counts(), [1, 1]);
  await s.raw.destroy();
});
test("primary read error survives failed release and forget still runs", async () => {
  const s = await setup([]);
  const primary = new Error("read failed");
  const fs = { ...s.fs, async readdir() { throw primary; }, async releasedir(...args: Parameters<typeof s.fs.releasedir>) { await s.fs.releasedir(...args); throw new Error("release failed"); } };
  await assert.rejects(readFuseDirectory(fs, "/dir"), error => error === primary);
  assert.deepEqual(s.counts(), [1, 1]);
  await s.raw.destroy();
});
