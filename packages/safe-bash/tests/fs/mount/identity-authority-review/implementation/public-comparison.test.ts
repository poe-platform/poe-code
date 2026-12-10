import { compareFuseInodes, linkFusePath, registerFuseIdentity, resolveFuseIdentity, resolveFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { readFuseDirectory, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import test from "node:test";
import { FsError } from "../../../../../src/contracts/errors.js";

import { createMemoryFuseFileSystem } from "../../../../../src/fs/memory/index.js";
import { openRealFuseFileSystem } from "../../../../../src/fs/real/index.js";
import { createMountFuseFileSystem } from "../../../../../src/fs/mount/index.js";
import { createReadOnlyFuseFileSystem } from "../../../../../src/fs/readonly/index.js";
import { createOverlayFuseFileSystem } from "../../../../../src/fs/overlay/index.js";
import { bytes, comparison, opaque, runCopy, seeded, text, wrapped } from "./support.js";

function forbidden(filesystem: FuseFileSystem, events: string[]): FuseFileSystem {
  const reject = (operation: string): never => { events.push(operation); throw new Error(`FORBIDDEN EFFECT: ${operation}`); };
  return opaque(filesystem, {
    open: async () => reject("open"), read: async () => reject("read"),
    write: async () => reject("write"), create: async () => reject("create"),
    publish: async () => reject("publish"), rename: async () => reject("rename"),
    unlink: async () => reject("unlink"), mkdir: async () => reject("mkdir"), setattr: async () => reject("setattr"),
  });
}

test("public wrapper comparison over memory: independent stores are distinct, aliases follow backing entries", async () => {
  const left = await seeded();
  const right = await seeded();
  await linkFusePath(left, "/source", "/hard");
  await symlinkFusePath(left, "/hard", "/soft");
  const observer = createReadOnlyFuseFileSystem(left);
  assert.equal(await comparison(observer, "/source", left, "/soft"), "same");
  assert.equal(await comparison(observer, "/source", right, "/source"), "distinct");
  assert.equal(await comparison(observer, "/source", left, "/target"), "distinct");
});

test("public wrapper comparison over real: different roots and clients preserve shared native identity", async context => {
  const scratch = await mkdtemp(`${tmpdir()}/safe-bash-identity-comparison-`);
  let directory: string | undefined = undefined;
  context.after(async () => {
    try { if (directory !== undefined) await rm(directory, { recursive: true }); }
    finally { await rmdir(scratch); }
  });
  directory = await mkdtemp(`${scratch}/native-`);
  await mkdir(`${directory}/nested`);
  const outer = await openRealFuseFileSystem(directory);
  const inner = await openRealFuseFileSystem(`${directory}/nested`);
  context.after(async () => { await Promise.all([outer.destroy(), inner.destroy()]); });
  await writeFuseFile(outer, "/nested/source", bytes("native source"));
  await linkFusePath(inner, "/source", "/alias");
  await writeFuseFile(inner, "/target", bytes("native target"));
  assert.equal(await comparison(createReadOnlyFuseFileSystem(outer), "/nested/source", inner, "/alias"), "same");
  assert.equal(await comparison(createReadOnlyFuseFileSystem(outer), "/nested/source", inner, "/target"), "distinct");
});

test("public comparison resolves BOTH operands through nested mounts and readonly wrappers", async () => {
  const store = await seeded();
  const left = createReadOnlyFuseFileSystem(createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/left",core:createReadOnlyFuseFileSystem(store),readOnly:false}]));
  const right = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/outer",core:createReadOnlyFuseFileSystem(createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/right",core:store,readOnly:false}])),readOnly:false}]);
  assert.equal(await comparison(left, "/left/source", right, "/outer/right/source"), "same");
  assert.equal(await comparison(right, "/outer/right/target", left, "/left/source"), "distinct");
  const result = await runCopy(right, "/outer/right/source", "/outer/right/target");
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /EROFS/u);
  assert.equal(await text(store, "/target"), "target sentinel");
});

test("overlay public comparison follows current selection without copy-up; new selection is re-observed", async () => {
  const lower = await seeded();
  const upper = createMemoryFuseFileSystem();
  const overlay = createOverlayFuseFileSystem({ lower, upper });
  const readonly = createReadOnlyFuseFileSystem(overlay);
  assert.equal(await comparison(readonly, "/source", lower, "/source"), "same");
  assert.deepEqual(await readFuseDirectory(upper, "/"), []);
  await writeFuseFile(overlay, "/source", bytes("upper source"));
  assert.equal(await comparison(createReadOnlyFuseFileSystem(lower), "/source", readonly, "/source"), "distinct");
  assert.equal(await text(lower, "/source"), "source sentinel");
});

test("unknown custom views remain unknown and public comparison acquires no content or mutation", async () => {
  const store = await seeded();
  const effects: string[] = [];
  const first = forbidden(store, effects);
  const second = forbidden(store, effects);
  const mount = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/one",core:first,readOnly:false},{path:"/two",core:second,readOnly:false}]);
  assert.equal(await comparison(mount, "/one/source", mount, "/two/source"), "unknown");
  const result = await runCopy(mount, "/one/source", "/two/source");
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /ENOTSUP/u);
  assert.deepEqual(effects, []);
  assert.equal(await text(store, "/source"), "source sentinel");
});

for (const failingSide of ["source", "peer"] as const) {
  for (const code of ["ENOENT", "EACCES", "EIO"] as const) {
    test(`public comparison propagates ${failingSide} ${code}, never unknown`, async () => {
      const store = await seeded();
      const failure = new FsError(code);
      const broken = opaque(store, { getattr: async () => { throw failure; }, lookup: async () => { throw failure; } });
      const owner = createReadOnlyFuseFileSystem(failingSide === "source" ? broken : store);
      await assert.rejects(comparison(owner, "/source", failingSide === "peer" ? broken : store, "/target"), { code });
    });
  }
}

test("cross-view identity uses registered storage ownership for hard-link aliases", async () => {
  const store = await seeded();
  await linkFusePath(store, "/source", "/alias");
  let calls = 0;
  store.sameInode = async () => { calls++; return false; };
  const mount = createMountFuseFileSystem([
    { path: "/", core: store, readOnly: false },
    { path: "/other", core: createReadOnlyFuseFileSystem(store), readOnly: false },
  ]);
  assert.equal(await comparison(mount, "/source", mount, "/other/alias"), "same");
  assert.equal(calls, 0);
  const result = await runCopy(mount, "/source", "/other/alias");
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /same file/u);
  assert.equal(await text(store, "/source"), "source sentinel");
});

for (const answer of ["same", 1]) {
  test(`invalid native sameInode response ${answer} fails before I/O`, async () => {
    const events: string[] = [];
    const view = forbidden(await seeded(), events);
    let calls = 0;
    Object.defineProperty(view, "sameInode", { value: async () => { calls++; return answer; } });
    const left = await resolveFusePath(view, "/source");
    try {
      const right = await resolveFusePath(view, "/target");
      try {
        await assert.rejects(compareFuseInodes(view, left.ino, view, right.ino, {}), { code: "EIO" });
      } finally { await right.forget(); }
    } finally { await left.forget(); }
    assert.equal(calls, 1);
    assert.deepEqual(events, []);
  });
}

test("both registered owners resolve the retained endpoints once through nested wrappers", async () => {
  const store = await seeded();
  const calls: string[] = [];
  const first = opaque(store), second = opaque(store);
  registerFuseIdentity(first, (ino, options) => { calls.push("first"); return resolveFuseIdentity(store, ino, options); });
  registerFuseIdentity(second, (ino, options) => { calls.push("second"); return resolveFuseIdentity(store, ino, options); });
  const mount = createMountFuseFileSystem([
    { path: "/", core: createReadOnlyFuseFileSystem(first), readOnly: false },
    { path: "/right", core: createReadOnlyFuseFileSystem(createReadOnlyFuseFileSystem(second)), readOnly: false },
  ]);
  assert.equal(await comparison(mount, "/source", mount, "/right/source"), "same");
  assert.deepEqual(calls, ["first", "second"]);
});

test("unregistered views remain unknown without invoking cross-provider comparisons", async () => {
  const store = await seeded();
  const views = [opaque(createReadOnlyFuseFileSystem(store)), opaque(createReadOnlyFuseFileSystem(store))];
  const calls: string[] = [];
  for (const fs of views) fs.sameInode = async () => { calls.push("sameInode"); return true; };
  assert.equal(await comparison(views[0]!, "/source", views[1]!, "/target"), "unknown");
  assert.deepEqual(calls, []);
});

for (const reject of [false, true]) {
  test(`errno-shaped cancellation during identity resolution stops the peer (reject=${reject})`, async () => {
    const store = await seeded();
    const controller = new AbortController();
    const reason = new FsError("ENOENT", { message: "caller cancellation" });
    const calls: string[] = [];
    const first = opaque(store), second = opaque(store);
    registerFuseIdentity(first, (_ino, options) => {
      assert.ok(options.signal);
      calls.push("first");
      controller.abort(reason);
      if (reject) throw new FsError("ENOENT", { message: "host late missing" });
      return undefined;
    });
    registerFuseIdentity(second, () => { calls.push("second"); return undefined; });
    await assert.rejects(comparison(first, "/source", second, "/target", { signal: controller.signal }), err => err === reason);
    assert.deepEqual(calls, ["first"]);
    assert.equal(await text(store, "/target"), "target sentinel");
  });
}

test("exclusive insertion race preserves source and newly arrived target bytes", async () => {
  const source = await seeded();
  const destination = createMemoryFuseFileSystem();
  const intercepted = wrapped(destination, {
    async create(parent, name, options) {
      await writeFuseFile(destination, "/new", bytes("raced target"));
      return destination.create!(parent, name, options);
    },
  });
  const mount = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/left",core:source,readOnly:false},{path:"/right",core:intercepted,readOnly:false}]);
  const result = await runCopy(mount, "/left/source", "/right/new");
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /EEXIST/u);
  assert.equal(await text(source, "/source"), "source sentinel");
  assert.equal(await text(destination, "/new"), "raced target");
});

test("overlay future upper writer alias cannot be authorized by distinct selected lower read views", async () => {
  const actualLower = await seeded();
  const actualUpper = createMemoryFuseFileSystem();
  await writeFuseFile(actualUpper, "/source", bytes("upper source"));
  const effects: string[] = [];
  let insert = false;
  const lookup = actualLower.lookup.bind(actualLower);
  actualLower.lookup = async (parent, name, options) => {
    const entry = await lookup(parent, name, options);
    if (insert && new TextDecoder().decode(name) === "target") {
      insert = false;
      await linkFusePath(actualUpper, "/source", "/target");
    }
    return entry;
  };
  const lower = actualLower, upper = actualUpper;
  upper.write = async () => { effects.push("write"); throw new Error("must guard upper alias"); };
  const overlay = createOverlayFuseFileSystem({ lower, upper });
  assert.equal(await comparison(overlay, "/source", overlay, "/target"), "distinct");
  insert = true;
  const result = await runCopy(overlay, "/source", "/target");
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /same file|EAGAIN/u);
  assert.deepEqual(effects, []);
  assert.equal(await text(actualUpper, "/source"), "upper source");
  assert.equal(await text(lower, "/target"), "target sentinel");
});
