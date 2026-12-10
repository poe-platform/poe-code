import { mkdirFusePath, openFuseFile, readFuseDirectory, readFuseFile, removeFusePath, renameFusePath, resolveFusePath, setattrFusePath, statFusePath, symlinkFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { FsError } from "../../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../src/fs/mount/index.js";
import { createOverlayFuseFileSystem } from "../../../src/fs/overlay/index.js";
import { createReadOnlyFuseFileSystem } from "../../../src/fs/readonly/index.js";
import { decode, deferred, encode, immutable, snapshot, wrapped } from "./helpers.js";

const mutators = new Set(["create", "createAnonymous", "write", "append", "mkdir", "unlink", "rmdir", "removeTree", "removeRecursive", "rename", "symlink", "link", "setattr", "publish", "publishBatch", "publishSymlink", "prepareTreeCleanup", "trashPut", "trashRestore"]);
interface Call { layer: string; method: string }

function observed(backend: FuseFileSystem, layer: string, calls: Call[]): FuseFileSystem {
  const view = wrapped(backend, {});
  for (const property of Object.keys(view)) {
    const value: unknown = Reflect.get(view, property);
    if (typeof value !== "function") continue;
    Reflect.set(view, property, (...args: unknown[]) => {
      calls.push({ layer, method: property });
      return Reflect.apply(value, view, args);
    });
  }
  return view;
}

function noMutations(calls: Call[]): void {
  assert.deepEqual(calls.filter(call => mutators.has(call.method)), []);
}

async function retained(context: TestContext) {
  const storage = createMemoryFuseFileSystem();
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/tree");
  await writeFuseFile(backing, "/tree/file", encode("lower"));
  await symlinkFusePath(backing, "tree", "/alias");
  const calls: Call[] = [];
  const { lower: protectedLower, mutations } = immutable(backing);
  const upper = observed(storage, "upper", calls);
  const lower = observed(protectedLower, "lower", calls);
  const overlay = createOverlayFuseFileSystem({ upper, lower });
  await mkdirFusePath(overlay, "/created");
  await writeFuseFile(overlay, "/removed", encode("retained bytes"));
  const held = await openFuseFile(overlay, "/removed", { flag: "r" });
  await removeFusePath(overlay, "/removed");
  context.after(async () => {
    await held.release();
    await overlay.destroy?.();
    assert.deepEqual(mutations, []);
  });
  calls.length = 0;
  return { overlay, storage, backing, upper, lower, calls, held };
}

for (const view of ["direct", "readonly", "mount", "nested-upper", "nested-lower", "composed"] as const) {
  test(`${view}: metadata leaves unlinked retained bytes hidden and does not mutate either layer`, async context => {
    const { overlay, storage, backing, calls, held } = await retained(context);
    let filesystem: FuseFileSystem = overlay;
    let prefix = "";
    if (view === "readonly") filesystem = createReadOnlyFuseFileSystem(overlay);
    if (view === "mount") {
      filesystem = createMountFuseFileSystem([{ path: "/", core: createMemoryFuseFileSystem(), readOnly: false }, { path: "/data", core: overlay, readOnly: false }]);
      prefix = "/data";
    }
    if (view === "nested-upper") filesystem = createOverlayFuseFileSystem({ upper: overlay, lower: createMemoryFuseFileSystem() });
    if (view === "nested-lower") filesystem = createOverlayFuseFileSystem({ upper: createMemoryFuseFileSystem(), lower: createReadOnlyFuseFileSystem(overlay) });
    if (view === "composed") {
      filesystem = createReadOnlyFuseFileSystem(createMountFuseFileSystem([{ path: "/", core: createMemoryFuseFileSystem(), readOnly: false }, { path: "/data", core: createOverlayFuseFileSystem({ upper: createMemoryFuseFileSystem(), lower: createReadOnlyFuseFileSystem(overlay) }), readOnly: false }]));
      prefix = "/data";
    }
    const beforeUpper = await snapshot(storage);
    const beforeLower = await snapshot(backing);
    calls.length = 0;
    const selected = await resolveFusePath(filesystem, `${prefix}/tree/file`);
    try {
      for (let repetition = 0; repetition < 2; repetition++) {
        const beforeMetadata = await statFusePath(filesystem, `${prefix}/tree/file`);
        assert.deepEqual((await readFuseDirectory(filesystem, `${prefix}/`)).map(entry => decode(entry.name)).sort(), ["alias", "created", "tree"]);
        for (const path of ["/tree", "/alias", "/tree/../alias/"]) {
          assert.deepEqual((await readFuseDirectory(filesystem, `${prefix}${path}`)).map(entry => ({ name: decode(entry.name), type: entry.type })), [{ name: "file", type: "file" }]);
        }
        assert.deepEqual(await statFusePath(filesystem, `${prefix}/tree/file`), beforeMetadata);
        assert.deepEqual(await statFusePath(filesystem, `${prefix}/tree/file`, { followFinal: false }), beforeMetadata);
        const again = await resolveFusePath(filesystem, `${prefix}/tree/file`);
        try { assert.equal(again.ino, selected.ino); } finally { await again.forget(); }
        await assert.rejects(statFusePath(filesystem, `${prefix}/removed`), { code: "ENOENT" });
        noMutations(calls);
        assert.deepEqual(await snapshot(storage), beforeUpper);
        assert.deepEqual(await snapshot(backing), beforeLower);
      }
      assert.equal(decode(await overlay.read(held.ino, held.fh, 0n, 64)), "retained bytes");
    } finally { await selected.forget(); }
  });
}

for (const scenario of ["missing", "not-directory", "permission", "backend-error"] as const) {
  test(`readdir ${scenario} preserves the error without mutations`, async context => {
    const state = await retained(context);
    let path = "/tree";
    const failure = new FsError("EIO");
    let expected = "EIO";
    if (scenario === "missing") { path = "/missing"; expected = "ENOENT"; }
    if (scenario === "not-directory") { path = "/tree/file"; expected = "ENOTDIR"; }
    if (scenario === "permission") { await setattrFusePath(state.backing, "/tree", { mode: 0 }); expected = "EACCES"; }
    const readdir = state.lower.readdir;
    if (scenario === "backend-error") state.lower.readdir = async () => { throw failure; };
    const before = await snapshot(state.storage);
    await assert.rejects(readFuseDirectory(state.overlay, path), { code: expected });
    noMutations(state.calls);
    assert.deepEqual(await snapshot(state.storage), before);
    state.lower.readdir = readdir;
  });
}

for (const method of ["stat", "lstat", "readdir"] as const) {
  test(`${method}: pre-aborted errno-shaped reasons cause no backend work`, async context => {
    const state = await retained(context);
    const reason = new FsError("ENOENT", { message: "cancel, not a missing path" });
    const options = { signal: AbortSignal.abort(reason) };
    const operation = method === "readdir" ? readFuseDirectory(state.overlay, "/", options)
      : statFusePath(state.overlay, "/", { ...options, followFinal: method === "stat" });
    await assert.rejects(operation, error => error === reason);
    assert.deepEqual(state.calls, []);
  });
}

test("in-flight readdir abort preserves the reason without mutations", async context => {
  const state = await retained(context);
  const controller = new AbortController();
  const reason = new FsError("ENOENT", { message: "cancel during backend listing" });
  const readdir = state.upper.readdir;
  state.upper.readdir = async (ino, dh, offset, limit, options) => {
    const entries = await readdir(ino, dh, offset, limit, options);
    controller.abort(reason);
    return entries;
  };
  await assert.rejects(readFuseDirectory(state.overlay, "/", { signal: controller.signal }), error => error === reason);
  noMutations(state.calls);
});

test("a canceled queued mutation cannot release the active writer", async context => {
  const state = await retained(context);
  const entered = deferred<void>();
  const release = deferred<void>();
  const mkdir = state.upper.mkdir!;
  state.upper.mkdir = async (...args) => { entered.resolve(); await release.promise; return mkdir(...args); };
  const writing = mkdirFusePath(state.overlay, "/first");
  await entered.promise;
  const controller = new AbortController();
  const reason = new FsError("EACCES");
  const canceled = mkdirFusePath(state.overlay, "/canceled", { signal: controller.signal });
  let nextFinished = false;
  const next = mkdirFusePath(state.overlay, "/next").then(() => { nextFinished = true; });
  try {
    controller.abort(reason);
    await assert.rejects(canceled, error => error === reason);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(nextFinished, false);
  } finally { release.resolve(); await writing; await next; }
  await assert.rejects(statFusePath(state.overlay, "/canceled"), { code: "ENOENT" });
});

test("metadata cannot expose an in-flight publication or reclaim a retained inode", async context => {
  const state = await retained(context);
  const entered = deferred<void>();
  const release = deferred<void>();
  const writing = state.overlay.publish!(state.overlay.root, encode("stream"), (async function* () {
    yield encode("first"); entered.resolve(); await release.promise; yield encode("last");
  })(), { expected: null });
  await entered.promise;
  state.calls.length = 0;
  try {
    assert.deepEqual((await readFuseDirectory(state.overlay, "/")).map(entry => decode(entry.name)).sort(), ["alias", "created", "tree"]);
    await assert.rejects(statFusePath(state.overlay, "/stream"), { code: "ENOENT" });
    noMutations(state.calls);
    assert.equal(decode(await state.overlay.read(state.held.ino, state.held.fh, 0n, 64)), "retained bytes");
  } finally { release.resolve(); const entry = await writing; await state.overlay.forget(entry.ino, 1); }
  assert.equal(decode(await readFuseFile(state.overlay, "/stream")), "firstlast");
});

test("metadata and handle release cannot undo committed whiteouts", async context => {
  const state = await retained(context);
  await writeFuseFile(state.overlay, "/tree/file", encode("upper retained content"));
  const held = await openFuseFile(state.overlay, "/tree/file", { flag: "r" });
  try {
    await removeFusePath(state.overlay, "/tree/file");
    const before = await snapshot(state.storage);
    state.calls.length = 0;
    assert.deepEqual(await readFuseDirectory(state.overlay, "/tree"), []);
    await assert.rejects(statFusePath(state.overlay, "/tree/file"), { code: "ENOENT" });
    noMutations(state.calls);
    assert.deepEqual(await snapshot(state.storage), before);
    assert.equal(decode(await state.overlay.read(held.ino, held.fh, 0n, 64)), "upper retained content");
  } finally { await held.release(); }
  await assert.rejects(statFusePath(state.overlay, "/tree/file"), { code: "ENOENT" });
  assert.equal(decode(await readFuseFile(state.backing, "/tree/file")), "lower");
});

test("metadata preserves rename opacity and retained identity", async context => {
  const state = await retained(context);
  await mkdirFusePath(state.backing, "/destination");
  await renameFusePath(state.overlay, "/tree", "/destination");
  await writeFuseFile(state.backing, "/destination/hidden-lower", encode("not visible"));
  const before = await snapshot(state.storage);
  const selected = await resolveFusePath(state.overlay, "/destination/file");
  state.calls.length = 0;
  try {
    assert.deepEqual((await readFuseDirectory(state.overlay, "/destination")).map(entry => decode(entry.name)), ["file"]);
    assert.deepEqual(await statFusePath(state.overlay, "/destination/file"), selected.attr);
    await assert.rejects(readFuseDirectory(state.overlay, "/tree"), { code: "ENOENT" });
    noMutations(state.calls);
    assert.deepEqual(await snapshot(state.storage), before);
  } finally { await selected.forget(); }
});
