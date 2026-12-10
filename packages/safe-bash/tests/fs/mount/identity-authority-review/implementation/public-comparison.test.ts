import { linkFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { readFuseDirectory, type EntryComparison, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import test from "node:test";
import { FsError } from "../../../../../src/contracts/errors.js";

import { createMemoryFuseFileSystem } from "../../../../../src/fs/memory/index.js";
import { createRealFuseFileSystem } from "../../../../../src/fs/real/index.js";
import { createMountFuseFileSystem } from "../../../../../src/fs/mount/index.js";
import { createReadOnlyFuseFileSystem } from "../../../../../src/fs/readonly/index.js";
import { createOverlayFuseFileSystem } from "../../../../../src/fs/overlay/index.js";
import { bytes, comparison, opaque, seeded, text, wrapped } from "./support.js";

function forbidden(filesystem: FuseFileSystem, events: string[]): FuseFileSystem {
  const reject = (operation: string): never => { events.push(operation); throw new Error(`FORBIDDEN EFFECT: ${operation}`); };
  return opaque(filesystem, {
    readFile: async () => reject("readFile"), readStream: () => reject("readStream"),
    writeFile: async () => reject("writeFile"), writeStream: async () => reject("writeStream"),
    copyFile: async () => reject("copyFile"), rename: async () => reject("rename"),
    rm: async () => reject("rm"), mkdir: async () => reject("mkdir"),
    truncate: async () => reject("truncate"),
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
  const outer = await createRealFuseFileSystem({ root: directory });
  const inner = await createRealFuseFileSystem({ root: `${directory}/nested` });
  await outer.writeFile("/nested/source", bytes("native source"));
  await inner.link!("/source", "/alias");
  await inner.writeFile("/target", bytes("native target"));
  assert.equal(await comparison(createReadOnlyFuseFileSystem(outer), "/nested/source", inner, "/alias"), "same");
  assert.equal(await comparison(createReadOnlyFuseFileSystem(outer), "/nested/source", inner, "/target"), "distinct");
});

test("public comparison resolves BOTH operands through nested mounts and readonly wrappers", async () => {
  const store = await seeded();
  const left = createReadOnlyFuseFileSystem(createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/left",core:createReadOnlyFuseFileSystem(store),readOnly:false}]));
  const right = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/outer",core:createReadOnlyFuseFileSystem(createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/right",core:store,readOnly:false}])),readOnly:false}]);
  assert.equal(await comparison(left, "/left/source", right, "/outer/right/source"), "same");
  assert.equal(await comparison(right, "/outer/right/target", left, "/left/source"), "distinct");
  await assert.rejects(right.copyFile("/outer/right/source", "/outer/right/target"), { code: "EROFS" });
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
  await assert.rejects(mount.copyFile("/one/source", "/two/source"), { code: "ENOTSUP" });
  assert.deepEqual(effects, []);
  assert.equal(await text(store, "/source"), "source sentinel");
});

for (const failingSide of ["source", "peer"] as const) {
  for (const code of ["ENOENT", "EACCES", "EIO"] as const) {
    test(`public comparison propagates ${failingSide} ${code}, never unknown`, async () => {
      const store = await seeded();
      const failure = new FsError(code);
      const broken = opaque(store, { stat: async () => { throw failure; }, lstat: async () => { throw failure; } });
      const owner = createReadOnlyFuseFileSystem(failingSide === "source" ? broken : store);
      await assert.rejects(comparison(owner, "/source", failingSide === "peer" ? broken : store, "/target"), { code });
    });
  }
}

test("complete known aliases override incompatible callback answers without querying either callback", async () => {
  const store = await seeded();
  await linkFusePath(store, "/source", "/alias");
  let calls = 0;
  const callback = async (): Promise<EntryComparison> => { calls++; return "distinct"; };
  const first = wrapped(store, { compareEntry: callback });
  const second = wrapped(store, { compareEntry: callback });
  const mount = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/left",core:first,readOnly:false},{path:"/right",core:second,readOnly:false}]);
  assert.equal(await comparison(mount, "/left/source", mount, "/right/alias"), "same");
  await assert.rejects(mount.copyFile("/left/source", "/right/alias"), { code: "EINVAL" });
  assert.equal(calls, 0);
  assert.equal(await text(store, "/source"), "source sentinel");
});

for (const answers of [["same", "distinct"], ["unknown", "invalid"]] as const) {
  test(`public comparison rejects ${answers.join("/")} before effects and queries each terminal at most once`, async () => {
    const store = await seeded();
    const effects: string[] = [];
    const calls: string[] = [];
    const first = wrapped(forbidden(store, effects), { compareEntry: async () => { calls.push("first"); return answers[0]; } });
    const second = wrapped(forbidden(store, effects), { compareEntry: async () => { calls.push("second"); return answers[1] as EntryComparison; } });
    const mount = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/first",core:createReadOnlyFuseFileSystem(first),readOnly:false},{path:"/second",core:second,readOnly:false}]);
    await assert.rejects(comparison(mount, "/first/source", mount, "/second/target"), { code: "EIO" });
    assert.deepEqual(calls, ["first", "second"]);
    assert.deepEqual(effects, []);
  });
}

test("one backend exposed twice negotiates once, not recursively through wrappers", async () => {
  const store = await seeded();
  const calls: string[] = [];
  const terminal = opaque(store, { compareEntry: async (path, peer, peerPath) => {
    calls.push(`${path}:${peerPath}`);
    assert.equal(peer, terminal);
    return path === peerPath ? "same" : "unknown";
  } });
  const mount = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/left",core:createReadOnlyFuseFileSystem(terminal),readOnly:false},{path:"/right",core:createReadOnlyFuseFileSystem(createReadOnlyFuseFileSystem(terminal)),readOnly:false}]);
  assert.equal(await comparison(mount, "/left/source", mount, "/right/source"), "same");
  assert.deepEqual(calls, ["/source:/source"]);
});

test("opaque forwarders of negotiating product methods return unknown without recursive metadata or duplicate calls", async () => {
  const store = await seeded();
  let metadata = 0;
  const leaf = opaque(store, { lstat: async (path, options) => {
    metadata++;
    const stat = await store.lstat(path, options);
    const { identityScope: ignoredScope, dev: ignoredDevice, ino: ignoredInode, ...unknown } = stat;
    return unknown;
  } });
  const first = createReadOnlyFuseFileSystem(leaf);
  const second = createReadOnlyFuseFileSystem(leaf);
  const calls: string[] = [];
  const forward = (filesystem: FuseFileSystem, name: string): FuseFileSystem => wrapped(filesystem, {
    compareEntry: async (...args) => {
      calls.push(name);
      const before = metadata;
      const result = await filesystem.compareEntry!(...args);
      assert.equal(metadata, before);
      return result;
    },
  });
  const mount = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/first",core:forward(first, "first"),readOnly:false},{path:"/second",core:forward(second, "second"),readOnly:false}]);
  assert.equal(await comparison(mount, "/first/source", mount, "/second/target"), "unknown");
  assert.deepEqual(calls, ["first", "second"]);
});

for (const reject of [false, true]) {
  test(`ENOENT-shaped cancellation between terminal queries stops peer (${reject ? "rejection" : "return"})`, async () => {
    const store = await seeded();
    const controller = new AbortController();
    const reason = new FsError("ENOENT", { message: "caller cancellation" });
    const calls: string[] = [];
    const first = opaque(store, { compareEntry: async (_path, _peer, _peerPath, options) => {
      assert.equal(options?.signal, controller.signal);
      calls.push("first"); controller.abort(reason);
      if (reject) throw new FsError("ENOENT", { message: "host late missing" });
      return "distinct";
    } });
    const second = opaque(store, { compareEntry: async () => { calls.push("second"); return "distinct"; } });
    const mount = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/left",core:first,readOnly:false},{path:"/right",core:second,readOnly:false}]);
    await assert.rejects(comparison(mount, "/left/source", mount, "/right/target", { signal: controller.signal }), error => error === reason);
    assert.deepEqual(calls, ["first"]);
    assert.equal(await text(store, "/target"), "target sentinel");
  });
}

test("exclusive insertion race preserves source and newly arrived target bytes", async () => {
  const source = await seeded();
  const destination = createMemoryFuseFileSystem();
  const intercepted = wrapped(destination, {
    writeStream: async (path, input, options) => {
      await writeFuseFile(destination, path, bytes("raced target"));
      await writeFuseFile(destination, path, input, options);
    },
    writeFile: async (path, data, options) => {
      await writeFuseFile(destination, path, bytes("raced target"));
      await writeFuseFile(destination, path, data, options);
    },
  });
  const mount = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/left",core:source,readOnly:false},{path:"/right",core:intercepted,readOnly:false}]);
  await assert.rejects(mount.copyFile("/left/source", "/right/new", { exclusive: true }), { code: "EEXIST" });
  assert.equal(await text(source, "/source"), "source sentinel");
  assert.equal(await text(destination, "/new"), "raced target");
});

test("overlay future upper writer alias cannot be authorized by distinct selected lower read views", async () => {
  const actualLower = await seeded();
  const actualUpper = createMemoryFuseFileSystem();
  await writeFuseFile(actualUpper, "/source", bytes("upper source"));
  const effects: string[] = [];
  let insert = false;
  const lower = wrapped(actualLower, { lstat: async (path, options) => {
    const stat = await actualLower.lstat(path, options);
    if (insert && path === "/target") {
      insert = false;
      await linkFusePath(actualUpper, "/source", "/target");
    }
    return stat;
  } });
  const upper = wrapped(actualUpper, {
    writeFile: async () => { effects.push("writeFile"); throw new Error("must guard upper alias"); },
    writeStream: async () => { effects.push("writeStream"); throw new Error("must guard upper alias"); },
    copyFile: async () => { effects.push("copyFile"); throw new Error("must guard upper alias"); },
  });
  const overlay = createOverlayFuseFileSystem({ lower, upper });
  assert.equal(await comparison(overlay, "/source", overlay, "/target"), "distinct");
  insert = true;
  await assert.rejects(overlay.copyFile("/source", "/target"), { code: "EINVAL" });
  assert.deepEqual(effects, []);
  assert.equal(await text(actualUpper, "/source"), "upper source");
  assert.equal(await text(lower, "/target"), "target sentinel");
});
