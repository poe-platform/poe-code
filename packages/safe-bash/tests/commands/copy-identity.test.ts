import { linkFusePath, readFuseDirectory, readFuseFile, removeFusePath, resolveFusePath, statFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "../../src/contracts/index.js";

import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../src/fs/mount/index.js";
import { compareCopyIdentity } from "../../src/commands/copy-identity.js";
import { fixture, run } from "./helpers.js";

function proxy(base: FuseFileSystem, methods: { [Key in keyof FuseFileSystem]?: FuseFileSystem[Key] | undefined }): FuseFileSystem {
  return new Proxy(base, { get(target, key) {
    const owner = key in methods ? methods : target, value = Reflect.get(owner, key);
    return typeof value === "function" ? value.bind(owner) : value;
  } });
}

test("cp permits colliding display inode coordinates from independent mounts", async () => {
  const left = createMemoryFuseFileSystem(), right = createMemoryFuseFileSystem();
  await writeFuseFile(left, "/source", Buffer.from("copied")); await writeFuseFile(right, "/target", Buffer.from("old"));
  const source = await statFusePath(left, "/source"), target = await statFusePath(right, "/target");
  assert.equal(source.ino, target.ino); assert.equal(source.dev, target.dev); assert.notEqual(source.identityDomain, target.identityDomain);
  const fs = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/left",core:left,readOnly:false},{path:"/right",core:right,readOnly:false}]);
  const result = await run("cp", ["/left/source", "/right/target"], { fs, cwd: "/" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(Buffer.from(await readFuseFile(right, "/target")).toString(), "copied");
  assert.equal(Buffer.from(await readFuseFile(left, "/source")).toString(), "copied");
});

test("cp rejects aliases before opening the destination", async () => {
  const base = await fixture({ source: "sentinel" }); await linkFusePath(base, "/work/source", "/work/alias");
  let copies = 0;
  const fs = proxy(base, { create: async () => { copies++; throw new Error("must not copy"); } });
  const result = await run("cp", ["source", "alias"], { fs });
  assert.equal(result.exitCode, 1); assert.match(result.stderr, /same file/u); assert.equal(copies, 0);
  assert.equal(Buffer.from(await readFuseFile(base, "/work/source")).toString(), "sentinel");
});

test("copy identity uses retained native tokens, never display metadata", async () => {
  const base = await fixture({ source: "new", target: "old" });
  await linkFusePath(base, "/work/source", "/work/alias");
  const native = base;
  const source = await resolveFusePath(native, "/work/source");
  const alias = await resolveFusePath(native, "/work/alias");
  const target = await resolveFusePath(native, "/work/target");
  try {
    assert.equal(await compareCopyIdentity(native, source, alias), "same");
    assert.equal(await compareCopyIdentity(native, source, { ...target, attr: source.attr }), "distinct");
    assert.equal(await compareCopyIdentity(native, source, { ...alias, attr: target.attr }), "same");
    assert.equal(await compareCopyIdentity(native, source, undefined), "unknown");
    assert.equal(await compareCopyIdentity(native, undefined, target), "unknown");
    const fs = proxy(native, {
      async lookup(...args) { const entry = await native.lookup(...args); return { ...entry, attr: { ...entry.attr, ino: 1n, dev: 1n } }; },
      async getattr(...args) { return { ...await native.getattr(...args), ino: 1n, dev: 1n }; },
    });
    const result = await run("cp", ["source", "target"], { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(Buffer.from(await readFuseFile(base, "/work/target")).toString(), "new");
  } finally { await Promise.all([source.forget(), alias.forget(), target.forget()]); }
});

test("cp -f does not unlink destination after an EACCES-shaped caller abort", async () => {
  const base = await fixture({ source: "source", target: "keep" }), controller = new AbortController();
  const reason = new FsError("EACCES", { message: "caller stopped" }); let removes = 0;
  const fs = proxy(base, { open: async () => { controller.abort(reason); throw reason; }, unlink: async () => { removes++; } });
  await assert.rejects(run("cp", ["-f", "source", "target"], { fs, signal: controller.signal }), error => error === reason);
  assert.equal(removes, 0); assert.equal(Buffer.from(await readFuseFile(base, "/work/target")).toString(), "keep");
});

test("ENOENT-shaped lookup abort is not reinterpreted as a missing path", async () => {
  const base = await fixture({ source: "source", target: "keep" }), controller = new AbortController();
  const reason = new FsError("ENOENT", { message: "caller stopped" }); let mutations = 0;
  const fs = proxy(base, { lookup: async () => { controller.abort(reason); throw reason; }, create: async () => { mutations++; throw new Error("must not create"); } });
  await assert.rejects(run("cp", ["source", "target"], { fs, signal: controller.signal }), error => error === reason);
  assert.equal(mutations, 0);
});

test("cp -f refuses absent native unlink authority after EACCES", async () => {
  const base = await fixture({ source: "source", target: "keep" });
  const fs = proxy(base, { open: async () => { throw new FsError("EACCES"); }, unlink: undefined });
  const result = await run("cp", ["-f", "source", "target"], { fs });
  assert.equal(result.exitCode, 1); assert.match(result.stderr, /ENOTSUP/u);
  assert.equal(Buffer.from(await readFuseFile(base, "/work/source")).toString(), "source"); assert.equal(Buffer.from(await readFuseFile(base, "/work/target")).toString(), "keep");
});

test("cp -f rechecks a destination replaced by a source hardlink before unlink", async () => {
  const base = await fixture({ source: "source", target: "keep" }); let removals = 0;
  const fs = proxy(base, { open: async () => { await removeFusePath(base, "/work/target"); await linkFusePath(base, "/work/source", "/work/target"); throw new FsError("EACCES"); }, unlink: async () => { removals++; } });
  const result = await run("cp", ["-f", "source", "target"], { fs });
  assert.equal(result.exitCode, 1); assert.match(result.stderr, /same file/u); assert.equal(removals, 0);
  assert.equal(Buffer.from(await readFuseFile(base, "/work/source")).toString(), "source"); assert.equal(Buffer.from(await readFuseFile(base, "/work/target")).toString(), "source");
});

test("cp -f retains legitimate unlink retry, but uses exclusive replacement creation", async () => {
  const base = await fixture({ source: "source", target: "keep" }); let copies = 0;
  const native = base;
  const fs = proxy(native, {
    open: async (ino, options) => { if (options?.access === "write") { copies++; throw new FsError("EACCES"); } return native.open(ino, options); },
    create: async (parent, name, options) => { copies++; assert.equal(options.flag, "wx"); return native.create!(parent, name, options); },
  });
  const result = await run("cp", ["-f", "source", "target"], { fs });
  assert.equal(result.exitCode, 0, result.stderr); assert.equal(copies, 2);
  assert.equal(Buffer.from(await readFuseFile(base, "/work/source")).toString(), "source"); assert.equal(Buffer.from(await readFuseFile(base, "/work/target")).toString(), "source");
});

test("cp refuses directory self-traversal through a second native mount before creating children", async () => {
  const memory = await fixture({ "source/file": "sentinel" });
  const mounted = createMountFuseFileSystem([{path:'/',core:memory,readOnly:false},{path:"/alias",core:memory,readOnly:false}]);
  mounted.mkdir = async () => assert.fail("self-traversal must refuse before creating a destination");
  const result = await run("cp", ["-r", "/work/source", "/alias/work/source/nested"], { fs: mounted });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /cannot copy a directory into itself/);
  assert.deepEqual((await readFuseDirectory(memory, "/work/source")).map(entry => Buffer.from(entry.name).toString()), ["file"]);
});

test("cp refuses unknown native identity before opening an existing destination", async () => {
  const memory = await fixture({ source: "source", target: "target" });
  const fs = memory;
  fs.sameInode = async () => undefined;
  let opened = false;
  const open = fs.open;
  fs.open = async (...args) => { opened = true; return open(...args); };
  const result = await run("cp", ["source", "target"], { fs });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /ENOTSUP/);
  assert.equal(opened, false);
  assert.equal(new TextDecoder().decode(await readFuseFile(memory, "/work/target")), "target");
});
