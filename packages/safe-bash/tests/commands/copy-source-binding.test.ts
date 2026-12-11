import { createMountFuseFileSystem, mkdirFusePath, readFuseFile, readlinkFusePath, removeFusePath, renameFusePath, resolveFusePath, statFusePath, symlinkFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";

import { fixture, run } from "./helpers.js";
import { FsError } from "../../src/contracts/index.js";
import { copyCheckedSource } from "../../src/commands/copy-source.js";

function view(native: FuseFileSystem, overrides: { [Key in keyof FuseFileSystem]?: FuseFileSystem[Key] | undefined }): FuseFileSystem {
  return new Proxy(native, { get(target, key) {
    const owner = Object.hasOwn(overrides, key) ? overrides : target;
    const value: unknown = Reflect.get(owner, key);
    return typeof value === "function" ? value.bind(owner) : value;
  } });
}

for (const reason of [undefined, null, false, 0, "", new Error("retained read failed")]) for (const secondary of [undefined, new Error("secondary close failure")]) {
  test(`copy preserves primary ${String(reason)} when retained-source release fails with ${String(secondary)}`, async () => {
    const backing = await fixture({ source: "ordinary" });
    const native = backing;
    const expected = await resolveFusePath(native, "/work/source");
    const { context } = await run("true", [], { fs: native });
    let closes = 0;
    let cleanup!: () => void | Promise<void>;
    const fs = view(native, {
      async read() { throw reason; },
      async release(ino, fh) { await native.release(ino, fh); if (ino === expected.ino) { closes++; throw secondary; } },
    });
    try {
      await copyCheckedSource({ ...context, fs, registerCleanup(close) { cleanup ??= close; } },
        "/work/source", "/work/new", expected, true).then(() => assert.fail("copy must reject"), error => assert.equal(error, reason));
      await cleanup();
      assert.equal(closes, 1);
      assert.equal(Buffer.from(await readFuseFile(backing, "/work/source")).toString(), "ordinary");
      assert.equal((await statFusePath(backing, "/work/new")).size, 0n);
    } finally { await expected.forget(); }
  });
}

for (const reason of [undefined, new Error("retained close failed")]) {
  test(`copy reports a retained-source release failure after successful writes: ${String(reason)}`, async () => {
    const backing = await fixture({ source: "ordinary", target: "old" });
    const native = backing, expected = await resolveFusePath(native, "/work/source");
    const { context } = await run("true", [], { fs: native });
    let closes = 0;
    let cleanup!: () => void | Promise<void>;
    const fs = view(native, { async release(ino, fh) { await native.release(ino, fh); if (ino === expected.ino) { closes++; throw reason; } } });
    try {
      await copyCheckedSource({ ...context, fs, registerCleanup(close) { cleanup ??= close; } },
        "/work/source", "/work/target", expected, false).then(() => assert.fail("copy must reject"), error => assert.equal(error, reason));
      await Promise.resolve().then(cleanup).then(() => assert.fail("release failure remains visible"), error => assert.equal(error, reason));
      assert.equal(closes, 1);
      assert.equal(Buffer.from(await readFuseFile(backing, "/work/target")).toString(), "ordinary");
    } finally { await expected.forget(); }
  });
}

for (const rejectRead of [false, true]) test(`copy drains an aborted native read before cleanup, rejection=${rejectRead}`, async () => {
  const backing = await fixture({ source: "payload" }), native = backing;
  const expected = await resolveFusePath(native, "/work/source");
  const { context } = await run("true", [], { fs: native });
  const controller = new AbortController(), reason = new Error("copy cancelled");
  let begin!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { begin = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  let cleanup!: () => void | Promise<void>;
  let closes = 0, writes = 0, settled = false;
  const fs = view(native, {
    async read() { begin(); await gate; if (rejectRead) throw new Error("late read failure"); return new Uint8Array(); },
    async release(ino, fh) { if (ino === expected.ino) closes++; await native.release(ino, fh); },
    async write(...args) { writes++; return native.write!(...args); },
  });
  const operation = copyCheckedSource({ ...context, fs, signal: controller.signal,
    registerCleanup(close) { cleanup ??= close; },
  }, "/work/source", "/work/new", expected, true).then(() => undefined, error => error).then(error => { settled = true; return error; });
  await started;
  controller.abort(reason);
  const closing = cleanup();
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(closes, 0);
    assert.equal(settled, false);
  } finally { release(); await Promise.resolve(closing).catch(error => { assert.equal(error, reason); }); assert.equal(await operation, reason); await expected.forget(); }
  await cleanup();
  assert.equal(closes, 1);
  assert.equal(writes, 0);
  assert.equal(Buffer.from(await readFuseFile(backing, "/work/source")).toString(), "payload");
  assert.equal((await statFusePath(backing, "/work/new")).size, 0n);
});

for (const command of ["cp", "mv"]) test(`${command} replaces a looping destination symlink across native mounts`, async () => {
  const source = await fixture({ source: "payload" }), destination = await fixture();
  await symlinkFusePath(destination, "target", "/work/target");
  const fs = createMountFuseFileSystem([
    { path: "/", core: (await fixture()), readOnly: false },
    { path: "/source", core: source, readOnly: false },
    { path: "/destination", core: destination, readOnly: false },
  ]);
  try {
    const result = await run(command, [...command === "cp" ? ["--remove-destination"] : [], "/source/work/source", "/destination/work/target"], { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal((await statFusePath(destination, "/work/target", {followFinal:false})).type, "file");
    assert.equal(Buffer.from(await readFuseFile(destination, "/work/target")).toString(), "payload");
    if (command === "mv") await assert.rejects(statFusePath(source, "/work/source"), { code: "ENOENT" });
    else assert.equal(Buffer.from(await readFuseFile(source, "/work/source")).toString(), "payload");
  } finally { await fs.destroy(); }
});

test("backup copy guards its replacement and backup in one publication", async () => {
  const backing = await fixture({ source: "new", target: "old" }), native = backing;
  let publications = 0;
  const fs = view(native, { async publish(...args) {
    assert.ok(args[3].expected);
    assert.equal(args[3].backup?.expected, null);
    assert.equal(args[3].backup?.rename, true);
    publications++;
    return native.publish!(...args);
  } });
  const result = await run("cp", ["-b", "source", "target"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(Buffer.from(await readFuseFile(backing, "/work/target")).toString(), "new");
  assert.equal(Buffer.from(await readFuseFile(backing, "/work/target~")).toString(), "old");
  assert.equal(Buffer.from(await readFuseFile(backing, "/work/source")).toString(), "new");
  assert.equal(publications, 1);
});

test("backup copy does not overwrite a replacement raced before guarded publication", async () => {
  const backing = await fixture({ source: "new", target: "old" }), native = backing;
  const fs = view(native, { async publish(...args) {
    await renameFusePath(backing, "/work/target", "/work/target~");
    await writeFuseFile(backing, "/work/target", new TextEncoder().encode("competitor"));
    return native.publish!(...args);
  } });
  const result = await run("cp", ["-b", "source", "target"], { fs });
  assert.equal(result.exitCode, 1);
  assert.equal(Buffer.from(await readFuseFile(backing, "/work/target")).toString(), "competitor");
  assert.equal(Buffer.from(await readFuseFile(backing, "/work/target~")).toString(), "old");
  assert.equal(Buffer.from(await readFuseFile(backing, "/work/source")).toString(), "new");
});

test("recursive copy resolves missing descendants through a parent symlink within its mount", async () => {
  const source = await fixture({ "tree/nested/file": "payload" }), destination = await fixture();
  await symlinkFusePath(destination, "/work", "/bridge");
  const root = (await fixture());
  delete root.create; delete root.write;
  const fs = createMountFuseFileSystem([
    { path: "/", core: root, readOnly: false },
    { path: "/source", core: source, readOnly: false },
    { path: "/destination", core: destination, readOnly: false },
  ]);
  try {
    const result = await run("cp", ["-r", "/source/work/tree", "/destination/bridge/new"], { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(Buffer.from(await readFuseFile(destination, "/work/new/nested/file")).toString(), "payload");
  } finally { await fs.destroy(); }
});

for (const empty of [false, true]) for (const existing of [false, true]) {
  test(`copy retains source bytes when destination acquisition replaces its pathname, empty=${empty}, existing=${existing}`, async () => {
    const backing = await fixture({ source: empty ? "" : "ordinary", ...existing ? { target: "old" } : {} }), native = backing;
    const expected = await resolveFusePath(native, "/work/source");
    const { context } = await run("true", [], { fs: native });
    let replacements = 0;
    const replace = async () => {
      replacements++;
      await renameFusePath(backing, "/work/source", "/work/held");
      await writeFuseFile(backing, "/work/source", new TextEncoder().encode("private"));
    };
    const fs = view(native, {
      async create(...args) { assert.equal(args[2].flag, "wx"); await replace(); return native.create!(...args); },
      async open(...args) { if (args[1]?.access === "write") await replace(); return native.open(...args); },
    });
    try { await copyCheckedSource({ ...context, fs }, "/work/source", "/work/target", expected, !existing); }
    finally { await expected.forget(); }
    assert.equal(Buffer.from(await readFuseFile(backing, "/work/target")).toString(), empty ? "" : "ordinary");
    assert.equal(Buffer.from(await readFuseFile(backing, "/work/source")).toString(), "private");
    assert.equal(replacements, 1);
  });
}

for (const fault of ["budget", "declared-budget", "growth", "shrink", "backing", "cancel", "race"] as const) {
  test(`exclusive copy preserves retained source on ${fault}`, async () => {
    const backing = await fixture({ source: "abc" }), native = backing;
    const expected = await resolveFusePath(native, "/work/source");
    const { context } = await run("true", [], { fs: native });
    const controller = new AbortController(), reason = new Error("copy cancelled");
    let reads = 0, closes = 0, writes = 0;
    const fs = view(native, {
      async read(...args) {
        reads++;
        if (fault === "growth") return new TextEncoder().encode("growth");
        if (fault === "shrink") return new Uint8Array();
        if (fault === "backing") return new Uint8Array(128 * 1024);
        const bytes = await native.read(...args);
        if (fault === "cancel") controller.abort(reason);
        return bytes;
      },
      async release(ino, fh) { if (ino === expected.ino) closes++; await native.release(ino, fh); },
      async create(...args) {
        assert.equal(args[2].flag, "wx");
        if (fault === "race") await writeFuseFile(backing, "/work/new", new TextEncoder().encode("competitor"));
        return native.create!(...args);
      },
      async write(...args) { writes++; return native.write!(...args); },
    });
    const inputBudget = fault === "budget" || fault === "declared-budget"
      ? { maxBytes: 2, check(size: number) { if (fault === "budget" && size > 2) throw new FsError("EFBIG"); } } : undefined;
    try {
      await assert.rejects(copyCheckedSource({ ...context, fs, signal: controller.signal, ...(inputBudget ? { inputBudget } : {}) },
        "/work/source", "/work/new", expected, true), fault === "cancel" ? error => error === reason
        : { code: fault === "race" ? "EEXIST" : fault === "budget" || fault === "declared-budget" ? "EFBIG" : fault === "backing" ? "EIO" : "EBUSY" });
      assert.equal(writes, 0);
      if (fault === "budget" || fault === "declared-budget") assert.equal(reads, 0);
      assert.equal(closes, 1);
      assert.equal(Buffer.from(await readFuseFile(backing, "/work/source")).toString(), "abc");
      if (fault === "race") assert.equal(Buffer.from(await readFuseFile(backing, "/work/new")).toString(), "competitor");
      else if (fault === "budget" || fault === "declared-budget") await assert.rejects(statFusePath(backing, "/work/new"), { code: "ENOENT" });
      else assert.equal((await statFusePath(backing, "/work/new")).size, 0n);
    } finally { await expected.forget(); }
  });
}

test("copy cleanup drains destination admission and closes its retained source before writing", async () => {
  const backing = await fixture({ source: "ordinary", target: "old" }), native = backing;
  const expected = await resolveFusePath(native, "/work/source");
  const { context } = await run("true", [], { fs: native });
  let cleanup!: () => void | Promise<void>, ready!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { ready = resolve; });
  const pending = new Promise<void>(resolve => { release = resolve; });
  let opened = 0, closed = 0, writes = 0;
  const fs = view(native, {
    async lookup(...args) { if (Buffer.from(args[1]).toString() === "target") { ready(); await pending; } return native.lookup(...args); },
    async open(...args) { if (args[0] === expected.ino) opened++; return native.open(...args); },
    async release(ino, fh) { if (ino === expected.ino) closed++; await native.release(ino, fh); },
    async write() { writes++; assert.fail("closed admission must not write"); },
  });
  const copying = copyCheckedSource({ ...context, fs, registerCleanup(close) { cleanup ??= close; } },
    "/work/source", "/work/target", expected, false);
  await started;
  const closing = cleanup();
  release();
  try { await assert.rejects(copying, { code: "EBADF" }); await closing; }
  finally { await expected.forget(); }
  assert.deepEqual({ opened, closed, writes }, { opened: 1, closed: 1, writes: 0 });
  assert.equal(Buffer.from(await readFuseFile(backing, "/work/target")).toString(), "old");
});

test("exclusive copy reports an existing looping symlink without following it", async () => {
  const backing = await fixture({ source: "ordinary" }), native = backing;
  await symlinkFusePath(backing, "target", "/work/target");
  const expected = await resolveFusePath(native, "/work/source");
  const { context } = await run("true", [], { fs: native });
  try { await assert.rejects(copyCheckedSource(context, "/work/source", "/work/target", expected, true), { code: "EEXIST" }); }
  finally { await expected.forget(); }
  assert.equal(await readlinkFusePath(backing, "/work/target"), "target");
  assert.equal(Buffer.from(await readFuseFile(backing, "/work/source")).toString(), "ordinary");
});

test("copy drains and closes a reader acquired while cleanup closes admission", async () => {
  const backing = await fixture({ source: "ordinary", target: "old" }), native = backing;
  const expected = await resolveFusePath(native, "/work/source");
  const { context } = await run("true", [], { fs: native });
  let cleanup!: () => void | Promise<void>, closes = 0;
  const fs = view(native, {
    async open(...args) { void cleanup(); return native.open(...args); },
    async release(...args) { closes++; await native.release(...args); },
  });
  try {
    await assert.rejects(copyCheckedSource({ ...context, fs, registerCleanup(close) { cleanup ??= close; } },
      "/work/source", "/work/target", expected, false), { code: "EBADF" });
    await cleanup();
    assert.equal(closes, 1);
    assert.equal(Buffer.from(await readFuseFile(backing, "/work/target")).toString(), "old");
  } finally { await expected.forget(); }
});

for (const command of ["cp", "mv"]) for (const existing of [false, true]) {
  test(`${command} uses retained source authority through ancestor replacement, existing=${existing}`, async () => {
    const backing = await fixture({ "sub/a": "ordinary", "/private/a": "topsecret", ...existing ? { "output/a": "old" } : {} });
    if (!existing) await mkdirFusePath(backing, "/work/output");
    const native = backing;
    let swaps = 0;
    const fs = view(native, {
      async rename() { throw new FsError("EXDEV"); },
      async open(...args) {
        if (args[1]?.access === "read" && !swaps) {
          swaps++;
          await renameFusePath(backing, "/work/sub", "/work/held");
          await symlinkFusePath(backing, "/private", "/work/sub");
          try { return await native.open(...args); }
          finally { await removeFusePath(backing, "/work/sub"); await renameFusePath(backing, "/work/held", "/work/sub"); }
        }
        return native.open(...args);
      },
    });
    const result = await run(command, ["sub/a", "output/a"], { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(swaps, 1);
    assert.equal(Buffer.from(await readFuseFile(backing, "/work/output/a")).toString(), "ordinary");
    assert.equal(Buffer.from(await readFuseFile(backing, "/private/a")).toString(), "topsecret");
    if (command === "mv") await assert.rejects(statFusePath(backing, "/work/sub/a"), { code: "ENOENT" });
    else assert.equal(Buffer.from(await readFuseFile(backing, "/work/sub/a")).toString(), "ordinary");
  });

  test(`${command} refuses native reader acquisition before destination effects, existing=${existing}`, async () => {
    const backing = await fixture({ source: "ordinary", ...existing ? { target: "old" } : {} }), native = backing;
    let writes = 0;
    const fs = view(native, {
      async rename() { throw new FsError("EXDEV"); },
      async open() { throw new FsError("ENOTSUP"); },
      async create() { writes++; assert.fail("unavailable read must not create output"); },
      async write() { writes++; assert.fail("unavailable read must not write output"); },
    });
    const result = await run(command, ["source", "target"], { fs });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /ENOTSUP/u);
    assert.equal(writes, 0);
    if (existing) assert.equal(Buffer.from(await readFuseFile(backing, "/work/target")).toString(), "old");
    else await assert.rejects(statFusePath(backing, "/work/target"), { code: "ENOENT" });
    assert.equal(Buffer.from(await readFuseFile(backing, "/work/source")).toString(), "ordinary");
  });
}

test("copyCheckedSource preserves primary read failure when release also rejects", async () => {
  const backing = await fixture({ source: "ordinary" }), native = backing;
  const fs = view(native, {
    async read() { throw new FsError("EIO", { message: "primary read failure" }); },
    async release(...args) { await native.release(...args); throw new FsError("EBADF", { message: "secondary close failure" }); },
  });
  const result = await run("cp", ["source", "target"], { fs });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /EIO.*primary read failure/u);
  assert.doesNotMatch(result.stderr, /secondary close failure/u);
});

for (const command of ["cp", "mv"]) test(`${command} transfers trees with bounded native content operations`, async () => {
  const source = await fixture({ "tree/nested/a": "alpha", "tree/b": "beta" }), destination = await fixture();
  const target = destination, create = target.create!, publish = target.publish!;
  let files = 0;
  const fs = createMountFuseFileSystem([
    { path: "/", core: (await fixture()), readOnly: false },
    { path: "/source", core: source, readOnly: false },
    { path: "/destination", core: Object.assign(target, {
      async create(...args: Parameters<typeof create>) { files++; return create(...args); },
      async publish(...[parent, name, bytes, options]: Parameters<typeof publish>) {
        files++;
        assert.equal(options.expected, null);
        return publish(parent, name, (async function* () {
          for await (const chunk of bytes) { assert.ok(chunk.byteLength <= 65536); yield chunk; }
        })(), options);
      },
    }), readOnly: false },
  ]);
  try {
    const result = await run(command, [...command === "cp" ? ["-r"] : [], "/source/work/tree", "/destination/work/tree"], { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(Buffer.from(await readFuseFile(destination, "/work/tree/nested/a")).toString(), "alpha");
    assert.equal(Buffer.from(await readFuseFile(destination, "/work/tree/b")).toString(), "beta");
    assert.equal(files, 2);
    if (command === "mv") await assert.rejects(statFusePath(source, "/work/tree"), { code: "ENOENT" });
    else assert.equal(Buffer.from(await readFuseFile(source, "/work/tree/nested/a")).toString(), "alpha");
  } finally { await fs.destroy(); }
});
