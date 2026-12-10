import { accessFusePath, readFuseDirectory, readFuseFile, readFuseFileStream, readlinkFusePath, realpathFusePath, removeFusePath, renameFusePath, setattrFusePath, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { mkdirFusePath, symlinkFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { collectBytes, toByteSource } from "../../../src/contracts/index.js";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../../../src/fs/overlay/index.js";
import { run } from "../../commands/helpers.js";
import { decode, encode, errno, fixture } from "./helpers.js";

test("overlay exports construct independent FileSystem instances", async () => {
  const first: FuseFileSystem = createOverlayFuseFileSystem({ upper: createMemoryFuseFileSystem(), lower: createMemoryFuseFileSystem() });
  const second = createOverlayFuseFileSystem({ upper: createMemoryFuseFileSystem(), lower: createMemoryFuseFileSystem() });
  await writeFuseFile(first, "/file", encode("first"));
  await assert.rejects(statFusePath(second, "/file"), errno("ENOENT"));
  assert.equal((await statFusePath(first, "/")).type, "directory");
  assert.throws(() => createOverlayFuseFileSystem({ upper: first, lower: first }), TypeError);
});

test("binary payloads and read results are isolated at call time", async (context) => {
  const { overlay } = await fixture(context);
  const bytes = Uint8Array.from({ length: 1024 }, (_, index) => index % 256);
  const expected = new Uint8Array(bytes);
  const writing = writeFuseFile(overlay, "/file", bytes);
  bytes.fill(0);
  await writing;
  const result = await readFuseFile(overlay, "/file");
  assert.deepEqual(result, expected);
  result.fill(9);
  assert.deepEqual(await readFuseFile(overlay, "/file"), expected);
});

for (const layer of ["upper", "lower"] as const) {
  test(`${layer}: write flags, append, mode, and truncation conform`, async (context) => {
    const { overlay } = await fixture(context, async (lower, upper) => {
      await writeFuseFile((layer === "lower" ? lower : upper), "/file", encode("old"), { mode: 0o640 });
    });
    for (const flag of ["wx", "ax"] as const) await assert.rejects(writeFuseFile(overlay, "/file", encode("bad"), { flag }), errno("EEXIST"));
    await writeFuseFile(overlay, "/file", encode("!"), { flag: "a", mode: 0o777 });
    assert.equal(decode(await readFuseFile(overlay, "/file")), "old!");
    assert.equal((await statFusePath(overlay, "/file")).mode! & 0o7777, 0o640);
    await setattrFusePath(overlay, "/file", { size: BigInt(6) });
    assert.deepEqual(await readFuseFile(overlay, "/file"), new Uint8Array([111, 108, 100, 33, 0, 0]));
    await setattrFusePath(overlay, "/file", { size: BigInt(2) });
    assert.equal(decode(await readFuseFile(overlay, "/file")), "ol");
    await writeFuseFile(overlay, "/file", encode("new"));
    await writeFuseFile(overlay, "/created", encode("new"), { flag: "a" });
    await writeFuseFile(overlay, "/exclusive", encode("new"), { flag: "ax" });
    assert.equal(decode(await readFuseFile(overlay, "/file")), "new");
  });

  test(`${layer}: cp is independent and checks overlay exclusivity`, async (context) => {
    const { overlay } = await fixture(context, async (lower, upper) => {
      await writeFuseFile((layer === "lower" ? lower : upper), "/file", encode("old"), { mode: 0o600 });
    });
    const options = { fs: overlay, cwd: "/" };
    const created = await run("cp", ["/file", "/copy"], options);
    assert.equal(created.exitCode, 0, created.stderr);
    assert.equal((await statFusePath(overlay, "/copy")).mode! & 0o7777, 0o600);
    await writeFuseFile(overlay, "/copy", encode("!"), { flag: "a" });
    assert.equal(decode(await readFuseFile(overlay, "/file")), "old");
    const exclusive = await run("cp", ["-n", "/copy", "/file"], options);
    assert.equal(exclusive.exitCode, 0, exclusive.stderr);
    assert.equal(decode(await readFuseFile(overlay, "/file")), "old");
    const self = await run("cp", ["/file", "/file"], options);
    assert.equal(self.exitCode, 1);
    assert.match(self.stderr, /are the same file/u);
    const replaced = await run("cp", ["/copy", "/file"], options);
    assert.equal(replaced.exitCode, 0, replaced.stderr);
    assert.equal(decode(await readFuseFile(overlay, "/file")), "old!");
  });

  test(`${layer}: metadata updates preserve content and lower`, async (context) => {
    const { overlay } = await fixture(context, async (lower, upper) => {
      const backend = layer === "lower" ? lower : upper;
      await mkdirFusePath(backend, "/dir");
      await writeFuseFile(backend, "/dir/file", encode("contents"), { mode: 0o640 });
      await setattrFusePath(backend, "/dir/file", { atimeNs: 1000000000n, mtimeNs: 2000000000n });
    });
    const initial = await statFusePath(overlay, "/dir/file");
    await setattrFusePath(overlay, "/dir/file", { mode: 0o600 });
    assert.equal((await statFusePath(overlay, "/dir/file")).mtimeNs, 2_000_000_000n);
    assert.equal((await statFusePath(overlay, "/dir/file")).atimeNs, initial.atimeNs);
    await setattrFusePath(overlay, "/dir/file", { atimeNs: 3000000000n, mtimeNs: 4000000000n });
    assert.equal((await statFusePath(overlay, "/dir/file")).mtimeNs, 4_000_000_000n);
    assert.equal((await statFusePath(overlay, "/dir/file")).atimeNs, 3_000_000_000n);
    assert.equal((await statFusePath(overlay, "/dir/file")).mode! & 0o7777, 0o600);
    assert.equal(decode(await readFuseFile(overlay, "/dir/file")), "contents");
    await setattrFusePath(overlay, "/dir", { mode: 0o700 });
    await setattrFusePath(overlay, "/dir", { atimeNs: 5000000000n, mtimeNs: 6000000000n });
    assert.equal((await statFusePath(overlay, "/dir")).mtimeNs, 6_000_000_000n);
  });

  test(`${layer}: directory rename preserves complete tree and symlinks`, async (context) => {
    const { overlay } = await fixture(context, async (lower, upper) => {
      const backend = layer === "lower" ? lower : upper;
      await mkdirFusePath(backend, "/tree/sub", { recursive: true });
      await writeFuseFile(backend, "/tree/sub/file", encode("value"));
      await symlinkFusePath(backend, "sub/file", "/tree/link");
      await writeFuseFile(backend, "/tree-sibling", encode("sibling"));
    });
    await renameFusePath(overlay, "/tree", "/moved");
    await assert.rejects(statFusePath(overlay, "/tree"), errno("ENOENT"));
    assert.equal(decode(await readFuseFile(overlay, "/moved/link")), "value");
    assert.equal(await readlinkFusePath(overlay, "/moved/link"), "sub/file");
    assert.equal(decode(await readFuseFile(overlay, "/tree-sibling")), "sibling");
    await renameFusePath(overlay, "/moved", "/moved");
    await assert.rejects(renameFusePath(overlay, "/absent", "/absent"), errno("ENOENT"));
    await assert.rejects(renameFusePath(overlay, "/moved", "/moved/sub/nested"), errno("EINVAL"));
  });
}

test("recursive mkdir, merged listings, and error types", async (context) => {
  const { overlay } = await fixture(context);
  await assert.rejects(mkdirFusePath(overlay, "/absent/child"), errno("ENOENT"));
  await mkdirFusePath(overlay, "/parent/child/deep", { recursive: true, mode: 0o750 });
  await mkdirFusePath(overlay, "/parent/child", { recursive: true });
  await writeFuseFile(overlay, "/parent/file", encode("value"));
  assert.deepEqual((await readFuseDirectory(overlay, "/parent")).map(e => ({ name: decode(e.name), type: e.type })), [{ name: "child", type: "directory" }, { name: "file", type: "file" }]);
  assert.equal((await statFusePath(overlay, "/parent/child")).mode! & 0o7777, 0o750);
  await assert.rejects(mkdirFusePath(overlay, "/parent"), errno("EEXIST"));
  await assert.rejects(readFuseFile(overlay, "/parent"), errno("EISDIR"));
  await assert.rejects(writeFuseFile(overlay, "/parent", encode("bad")), errno("EISDIR"));
  await assert.rejects(readFuseDirectory(overlay, "/parent/file"), errno("ENOTDIR"));
  await assert.rejects(removeFusePath(overlay, "/parent"), errno("EISDIR"));
  await assert.rejects(removeFusePath(overlay, "/", { recursive: true }), errno("EBUSY"));
  await removeFusePath(overlay, "/parent", { recursive: true });
  await removeFusePath(overlay, "/absent", { force: true });
  await assert.rejects(removeFusePath(overlay, "/absent"), errno("ENOENT"));
});

test("rename replacement type and nonempty checks leave entries intact", async (context) => {
  const { overlay } = await fixture(context, async (lower) => {
    await mkdirFusePath(lower, "/dir");
    await writeFuseFile(lower, "/dir/file", encode("value"));
    await writeFuseFile(lower, "/file", encode("other"));
    await mkdirFusePath(lower, "/empty");
  });
  await assert.rejects(renameFusePath(overlay, "/file", "/dir"), errno("EISDIR"));
  await assert.rejects(renameFusePath(overlay, "/dir", "/file"), errno("ENOTDIR"));
  await assert.rejects(renameFusePath(overlay, "/empty", "/dir"), errno("ENOTEMPTY"));
  await renameFusePath(overlay, "/dir/file", "/file");
  assert.equal(decode(await readFuseFile(overlay, "/file")), "value");
  await renameFusePath(overlay, "/dir", "/empty");
  assert.deepEqual(await readFuseDirectory(overlay, "/empty"), []);
});

test("path validation does not collapse symlink-sensitive components", async (context) => {
  const { overlay } = await fixture(context, async (lower) => {
    await mkdirFusePath(lower, "/tree/sub", { recursive: true });
    await writeFuseFile(lower, "/tree/value", encode("inside"));
    await writeFuseFile(lower, "/value", encode("outside"));
    await symlinkFusePath(lower, "tree/sub", "/link");
  });
  assert.equal(decode(await readFuseFile(overlay, "/link/../value")), "inside");
  assert.equal(await realpathFusePath(overlay, "link/../value"), "/tree/value");
  await assert.rejects(statFusePath(overlay, "/value/"), errno("ENOTDIR"));
  await assert.rejects(statFusePath(overlay, "/value/../tree"), errno("ENOTDIR"));
  await assert.rejects(writeFuseFile(overlay, "/absent/file", encode("bad")), errno("ENOENT"));
  for (const path of ["", "/nul\0name", null, 23, {}]) {
    await assert.rejects(writeFuseFile(overlay, path as string, encode("bad")), errno(path === "" ? "ENOENT" : "EINVAL"));
  }
  await assert.rejects(statFusePath(overlay, `/${"x".repeat(256)}`), errno("ENAMETOOLONG"));
});

test("invalid values and flags reject without data loss", async (context) => {
  const { overlay } = await fixture(context);
  await writeFuseFile(overlay, "/file", encode("value"));
  for (const maxBytes of [-1, NaN, 0.5]) await assert.rejects(readFuseFile(overlay, "/file", { maxBytes }), errno("EINVAL"));
  assert.equal(decode(await readFuseFile(overlay, "/file", { maxBytes: Infinity })), "value");
  for (const mode of [-1, NaN, 0o10000, 0.5]) await assert.rejects(writeFuseFile(overlay, "/file", encode("bad"), { mode }), errno("EINVAL"));
  await assert.rejects(writeFuseFile(overlay, "/file", encode("bad"), { flag: "invalid" as "w" }), errno("EINVAL"));
  await assert.rejects(writeFuseFile(overlay, "/file", "bad" as unknown as Uint8Array), errno("EINVAL"));
  await assert.rejects(accessFusePath(overlay, "/file", 8), errno("EINVAL"));
  await assert.rejects(setattrFusePath(overlay, "/file", { atimeNs: NaN as unknown as bigint, mtimeNs: 0n }), errno("EINVAL"));
  await assert.rejects(setattrFusePath(overlay, "/file", { size: BigInt(-1) }), errno("EINVAL"));
  assert.equal(decode(await readFuseFile(overlay, "/file")), "value");
});

test("owner permissions are checked before staged replacement", async (context) => {
  const { overlay } = await fixture(context);
  await writeFuseFile(overlay, "/readonly", encode("value"), { mode: 0o444 });
  await assert.rejects(writeFuseFile(overlay, "/readonly", encode("bad")), errno("EACCES"));
  await assert.rejects(accessFusePath(overlay, "/readonly", 2), errno("EACCES"));
  await accessFusePath(overlay, "/readonly", 4);
  await setattrFusePath(overlay, "/readonly", { mode: 0o644 });
  await writeFuseFile(overlay, "/readonly", encode("!"), { flag: "a" });
  await mkdirFusePath(overlay, "/no-search", { mode: 0o600 });
  await assert.rejects(statFusePath(overlay, "/no-search/file"), errno("EACCES"));
});

test("delegated stream methods preserve flags, slicing, and source isolation", async (context) => {
  const { overlay } = await fixture(context, async (lower) => { await writeFuseFile(lower, "/file", encode("base")); });
  const reused = encode("12");
  await writeFuseFile(overlay, "/file", (async function* () { yield reused; reused.fill(51); yield reused; })(), { flag: "a" });
  assert.equal(decode(await readFuseFile(overlay, "/file")), "base1233");
  const sliced = await collectBytes(readFuseFileStream(overlay, "/file", { start: 2, endExclusive: 7, chunkSize: 2 }), { maxBytes: 20 });
  assert.equal(decode(sliced), "se123");
  await writeFuseFile(overlay, "/file", toByteSource("replacement"));
  assert.equal(decode(await readFuseFile(overlay, "/file")), "replacement");
  await assert.rejects(writeFuseFile(overlay, "/file", toByteSource("bad"), { flag: "wx" }), errno("EEXIST"));
  assert.deepEqual(await readFuseFile(overlay, "/file"), encode("replacement"));
});
