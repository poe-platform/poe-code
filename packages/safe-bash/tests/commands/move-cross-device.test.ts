import { linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, removeFusePath, readlinkFusePath, statFusePath, symlinkFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "../../src/contracts/index.js";

import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../src/fs/mount/index.js";
import { MoveBudget } from "../../src/commands/move.js";
import { run } from "./helpers.js";

function proxy(base: FuseFileSystem, methods: Partial<FuseFileSystem>): FuseFileSystem {
  return new Proxy(base, { get(target, key) {
    const owner = key in methods ? methods : target, value = Reflect.get(owner, key);
    return typeof value === "function" ? value.bind(owner) : value;
  } });
}

async function pair(existing = false, shared = false) {
  const left = createMemoryFuseFileSystem(), right = shared ? left : createMemoryFuseFileSystem();
  await writeFuseFile(left, "/source", Buffer.from("payload"));
  if (existing) await writeFuseFile(right, "/target", Buffer.from("previous"));
  const fs = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/left",core:left,readOnly:false},{path:"/right",core:right,readOnly:false}]);
  return { left, right, fs };
}

async function contents(fs: FuseFileSystem, path: string): Promise<string> { return Buffer.from(await readFuseFile(fs, path)).toString(); }

for (const shared of [false, true]) for (const existing of [false, true]) {
  test(`cross-mount file move admission: shared=${shared} existing=${existing}`, async () => {
    const { fs, left, right } = await pair(existing, shared);
    const result = await run("mv", ["-v", "/left/source", "/right/target"], { fs, cwd: "/" });
    assert.equal(result.exitCode, 0, result.stderr); assert.equal(await contents(right, "/target"), "payload");
    await assert.rejects(statFusePath(left, "/source", {followFinal:false}), { code: "ENOENT" });
    assert.match(result.stdout, /source.*target/u);
  });
}

for (const flags of [[], ["-u"], ["-n"]]) test(`cross-mount hardlink alias preserves same-file status: ${flags}`, async () => {
  const { fs, left } = await pair(false, true); await linkFusePath(left, "/source", "/target");
  let copies = 0, removals = 0;
  const wrapped = proxy(fs, { publish: async () => { copies++; assert.fail("unexpected publication"); }, unlink: async () => { removals++; } });
  const result = await run("mv", [...flags, "/left/source", "/right/target"], { fs: wrapped, cwd: "/" });
  assert.equal(result.exitCode, flags.includes("-n") ? 0 : 1, result.stderr); assert.equal(copies, 0); assert.equal(removals, 0);
  assert.equal(await contents(left, "/source"), "payload"); assert.equal(await contents(left, "/target"), "payload");
});

test("mv -u rejects an identical source and destination path", async () => {
  const { fs, left } = await pair();
  const result = await run("mv", ["-u", "/left/source", "/left/source"], { fs, cwd: "/" });
  assert.equal(result.exitCode, 1, result.stderr);
  assert.match(result.stderr, /same file/u);
  assert.equal(await contents(left, "/source"), "payload");
});

test("missing destination revision rejects before publication or deletion", async () => {
  const { fs, left, right } = await pair(true); let copies = 0, removals = 0;
  const wrapped = proxy(fs, { async lookup(parent, name, options) {
    const entry = await fs.lookup(parent, name, options);
    if (Buffer.from(name).toString() !== "target") return entry;
    const { revision: ignored, ...attr } = entry.attr; void ignored;
    return { ...entry, attr };
  }, publish: async () => { copies++; assert.fail("unguarded publication"); }, unlink: async () => { removals++; } });
  const result = await run("mv", ["/left/source", "/right/target"], { fs: wrapped, cwd: "/" });
  assert.equal(result.exitCode, 1); assert.match(result.stderr, /conditional publication/u);
  assert.equal(copies, 0); assert.equal(removals, 0); assert.equal(await contents(left, "/source"), "payload"); assert.equal(await contents(right, "/target"), "previous");
});

test("raced missing destination uses conditional publication", async () => {
  const { fs, left, right } = await pair(); let removals = 0;
  const wrapped = proxy(fs, { async publish(parent, name, source, options) {
    assert.equal(options.expected, null); await writeFuseFile(right, "/target", Buffer.from("concurrent")); return fs.publish!(parent, name, source, options);
  }, unlink: async () => { removals++; } });
  const result = await run("mv", ["/left/source", "/right/target"], { fs: wrapped, cwd: "/" });
  assert.equal(result.exitCode, 1); assert.equal(removals, 0);
  assert.equal(await contents(left, "/source"), "payload"); assert.equal(await contents(right, "/target"), "concurrent");
});

for (const code of ["EIO", "EACCES", "ENOTSUP"] as const) test(`non-EXDEV rename ${code} never starts fallback`, async () => {
  const { fs, left } = await pair(); let copies = 0;
  const wrapped = proxy(fs, { rename: async () => { throw new FsError(code); }, publish: async () => { copies++; assert.fail("unexpected publication"); } });
  const result = await run("mv", ["/left/source", "/right/target"], { fs: wrapped, cwd: "/" });
  assert.equal(result.exitCode, 1); assert.equal(copies, 0); assert.equal(await contents(left, "/source"), "payload");
});

test("EXDEV-shaped caller abort does not trigger fallback or mutate source", async () => {
  const { fs, left } = await pair(), controller = new AbortController(), reason = new FsError("EXDEV"); let copies = 0;
  const wrapped = proxy(fs, { rename: async () => { controller.abort(reason); throw reason; }, publish: async () => { copies++; assert.fail("unexpected publication"); } });
  await assert.rejects(run("mv", ["/left/source", "/right/target"], { fs: wrapped, cwd: "/", signal: controller.signal }), error => error === reason);
  assert.equal(copies, 0); assert.equal(await contents(left, "/source"), "payload");
});

test("failed publication never removes source or exposes an incomplete destination", async () => {
  const { fs, left, right } = await pair(); let removals = 0;
  const wrapped = proxy(fs, { async publish(parent, name, source, options) {
    assert.ok(options.signal);
    return fs.publish!(parent, name, (async function* () {
      for await (const bytes of source) { yield bytes.subarray(0, 1); throw new FsError("EIO"); }
    })(), options);
  }, unlink: async () => { removals++; } });
  const result = await run("mv", ["/left/source", "/right/target"], { fs: wrapped, cwd: "/" });
  assert.equal(result.exitCode, 1); assert.equal(removals, 0); assert.equal(await contents(left, "/source"), "payload");
  await assert.rejects(statFusePath(right, "/target"), { code: "ENOENT" });
});

test("source replacement after publication is retained with an explicit partial-move failure", async () => {
  const { fs, left, right } = await pair(); let removals = 0;
  const wrapped = proxy(fs, { async publish(...args) {
    const result = await fs.publish!(...args); await removeFusePath(left, "/source"); await writeFuseFile(left, "/source", Buffer.from("changed")); return result;
  }, unlink: async () => { removals++; } });
  const result = await run("mv", ["/left/source", "/right/target"], { fs: wrapped, cwd: "/" });
  assert.equal(result.exitCode, 1); assert.match(result.stderr, /source changed/u); assert.equal(removals, 0);
  assert.equal(await contents(left, "/source"), "changed"); assert.equal(await contents(right, "/target"), "payload");
});

test("caller cancellation reaches publication and conditional removal signals", async () => {
  const { fs, left } = await pair(), controller = new AbortController();
  const seen: string[] = [];
  const signals: AbortSignal[] = [];
  const wrapped = proxy(fs, {
    async publish(parent, name, source, options) { assert.ok(options.signal); signals.push(options.signal); seen.push("copy"); return fs.publish!(parent, name, source, options); },
    async unlink(parent, name, options) { assert.ok(options?.signal); signals.push(options.signal); assert.ok(options.expected); seen.push("remove"); return fs.unlink!(parent, name, options); },
  });
  const result = await run("mv", ["/left/source", "/right/target"], { fs: wrapped, cwd: "/", signal: controller.signal });
  assert.equal(result.exitCode, 0, result.stderr); assert.deepEqual(seen, ["copy", "remove"]); await assert.rejects(statFusePath(left, "/source"), { code: "ENOENT" });
  for (const signal of signals) assert.equal(signal.aborted, false);
  await fs.destroy();

  for (const phase of ["copy", "remove"]) {
    const { fs, left, right } = await pair(), controller = new AbortController();
    const reason = new Error("caller cancellation");
    const signals: AbortSignal[] = [];
    const wrapped = proxy(fs, {
      async publish(parent, name, source, options) {
        assert.ok(options.signal); assert.equal(options.signal.aborted, false);
        if (phase === "copy") { signals.push(options.signal); controller.abort(reason); }
        return fs.publish!(parent, name, source, options);
      },
      async unlink(parent, name, options) {
        assert.ok(options?.signal); assert.ok(options.expected); assert.equal(options.signal.aborted, false);
        signals.push(options.signal); controller.abort(reason);
        return fs.unlink!(parent, name, options);
      },
    });
    try {
      await assert.rejects(run("mv", ["/left/source", "/right/target"], { fs: wrapped, cwd: "/", signal: controller.signal }), error => error === reason);
      assert.equal(signals.length, 1);
      for (const signal of signals) assert.equal(signal.reason, reason);
      assert.equal(await contents(left, "/source"), "payload");
      if (phase === "copy") await assert.rejects(statFusePath(right, "/target"), { code: "ENOENT" });
      else assert.equal(await contents(right, "/target"), "payload");
    } finally { await fs.destroy(); }
  }
});

test("cross-mount symlink moves the link, not its referent", async () => {
  const { fs, left, right } = await pair(); await symlinkFusePath(left, "source", "/link");
  const result = await run("mv", ["/left/link", "/right/link"], { fs, cwd: "/" });
  assert.equal(result.exitCode, 0, result.stderr); assert.equal(await readlinkFusePath(right, "/link"), "source");
  assert.equal(await contents(left, "/source"), "payload"); await assert.rejects(statFusePath(left, "/link", {followFinal:false}), { code: "ENOENT" });
});

test("destination symlink is replaced instead of modifying its referent", async () => {
  const { fs, left, right } = await pair(); await writeFuseFile(right, "/keep", Buffer.from("sentinel")); await symlinkFusePath(right, "keep", "/target");
  const result = await run("mv", ["/left/source", "/right/target"], { fs, cwd: "/" });
  assert.equal(result.exitCode, 0, result.stderr); assert.equal(await contents(right, "/keep"), "sentinel");
  assert.equal((await statFusePath(right, "/target", {followFinal:false})).type, "file"); await assert.rejects(statFusePath(left, "/source", {followFinal:false}), { code: "ENOENT" });
});

async function directoryPair() {
  const left = createMemoryFuseFileSystem(), right = createMemoryFuseFileSystem();
  await mkdirFusePath(left, "/tree/deep", { recursive: true }); await writeFuseFile(left, "/tree/first", Buffer.from("first")); await writeFuseFile(left, "/tree/deep/last", Buffer.from("last"));
  const fs = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/left",core:left,readOnly:false},{path:"/right",core:right,readOnly:false}]);
  return { fs, left, right };
}

test("directory move publishes all children before conditional source cleanup", async () => {
  const { fs, left, right } = await directoryPair(); const sequence: string[] = [];
  const wrapped = proxy(fs, {
    async publish(...args) { sequence.push("copy"); return fs.publish!(...args); },
    async unlink(...args) { sequence.push("remove"); assert.equal(await contents(right, "/tree/first"), "first"); assert.equal(await contents(right, "/tree/deep/last"), "last"); return fs.unlink!(...args); },
    async rmdir(...args) { sequence.push("remove"); return fs.rmdir!(...args); },
  });
  const result = await run("mv", ["/left/tree", "/right/tree"], { fs: wrapped, cwd: "/" });
  assert.equal(result.exitCode, 0, result.stderr); assert.deepEqual(sequence.slice(0, 2), ["copy", "copy"]); await assert.rejects(statFusePath(left, "/tree", {followFinal:false}), { code: "ENOENT" });
});

test("publication failure in a directory leaves every original entry present", async () => {
  const { fs, left } = await directoryPair(); let calls = 0, removals = 0;
  const wrapped = proxy(fs, { async publish(...args) { if (++calls === 2) throw new FsError("ENOSPC"); return fs.publish!(...args); }, unlink: async () => { removals++; }, rmdir: async () => { removals++; } });
  const result = await run("mv", ["/left/tree", "/right/tree"], { fs: wrapped, cwd: "/" });
  assert.equal(result.exitCode, 1); assert.equal(removals, 0); assert.equal(await contents(left, "/tree/first"), "first"); assert.equal(await contents(left, "/tree/deep/last"), "last");
});

test("new source child during cleanup is never swept by recursive deletion", async () => {
  const { fs, left, right } = await directoryPair(); let inserted = false;
  const wrapped = proxy(fs, { async unlink(...args) {
    const result = await fs.unlink!(...args);
    if (!inserted) { inserted = true; await writeFuseFile(left, "/tree/new-child", Buffer.from("must survive")); }
    return result;
  } });
  const result = await run("mv", ["/left/tree", "/right/tree"], { fs: wrapped, cwd: "/" });
  assert.equal(result.exitCode, 1); assert.match(result.stderr, /ENOTEMPTY/u);
  assert.equal(await contents(left, "/tree/new-child"), "must survive"); assert.equal(await contents(right, "/tree/first"), "first"); assert.equal(await contents(right, "/tree/deep/last"), "last");
});

test("directory self-traversal through repeated mounts is rejected before writes", async () => {
  const { left } = await directoryPair(); const fs = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/left",core:left,readOnly:false},{path:"/right",core:left,readOnly:false}]);
  const result = await run("mv", ["/left/tree", "/right/tree/inside"], { fs, cwd: "/" });
  assert.equal(result.exitCode, 1); assert.match(result.stderr, /into itself/u); await assert.rejects(statFusePath(left, "/tree/inside"), { code: "ENOENT" });
});

test("missing atomic entry removal method fails before copies", async () => {
  const { fs, right } = await directoryPair();
  const wrapped = new Proxy(fs, { get(target, key) { const value = Reflect.get(target, key); return key === "unlink" ? undefined : typeof value === "function" ? value.bind(target) : value; } });
  const result = await run("mv", ["/left/tree", "/right/tree"], { fs: wrapped, cwd: "/" });
  assert.equal(result.exitCode, 1); assert.match(result.stderr, /ENOTSUP/u); assert.deepEqual(await readFuseDirectory(right, "/"), []);
});

test("explicit unsupported timestamp preservation warns without making ordinary moves unusable", async () => {
  const { fs, left, right } = await pair();
  const wrapped = proxy(fs, { async setattr(ino, changes, fh, options) { if (changes.mtimeNs !== undefined) throw new FsError("ENOTSUP"); return fs.setattr!(ino, changes, fh, options); } });
  const result = await run("mv", ["/left/source", "/right/target"], { fs: wrapped, cwd: "/" });
  assert.equal(result.exitCode, 0); assert.match(result.stderr, /cannot preserve timestamps/u);
  assert.equal(await contents(right, "/target"), "payload"); await assert.rejects(statFusePath(left, "/source"), { code: "ENOENT" });
});

for (const aborted of [false, true]) test(`timestamp errors are not broadly swallowed: aborted=${aborted}`, async () => {
  const { fs, left } = await pair(), controller = new AbortController();
  const reason = new FsError(aborted ? "ENOTSUP" : "EIO"); let removals = 0;
  const wrapped = proxy(fs, { async setattr(ino, changes, fh, options) { if (changes.mtimeNs === undefined) return fs.setattr!(ino, changes, fh, options); if (aborted) controller.abort(reason); throw reason; }, unlink: async () => { removals++; } });
  const running = run("mv", ["/left/source", "/right/target"], { fs: wrapped, cwd: "/", signal: controller.signal });
  if (aborted) await assert.rejects(running, error => error === reason);
  else assert.equal((await running).exitCode, 1);
  assert.equal(removals, 0); assert.equal(await contents(left, "/source"), "payload");
});

test("captured source revision guards removal when fresh metadata omits it", async () => {
  const { fs, left } = await pair(); let copied = false, removals = 0;
  let revision: unknown;
  const wrapped = proxy(fs, { async publish(...args) { const result = await fs.publish!(...args); copied = true; return result; },
    async lookup(parent, name, options) {
      const entry = await fs.lookup(parent, name, options);
      if (Buffer.from(name).toString() !== "source") return entry;
      if (!copied) { revision = entry.attr.revision; return entry; }
      const { revision: ignored, ...attr } = entry.attr; void ignored;
      return { ...entry, attr };
    }, async unlink(parent, name, options) {
      removals++; assert.ok(revision); assert.equal(options!.expected, revision); return fs.unlink!(parent, name, options);
    },
  });
  const result = await run("mv", ["/left/source", "/right/target"], { fs: wrapped, cwd: "/" });
  assert.equal(result.exitCode, 0, result.stderr); assert.equal(removals, 1);
  await assert.rejects(statFusePath(left, "/source"), { code: "ENOENT" });
});

test("move planning has no default entry quota and preserves its caller signal", async () => {
  const controller = new AbortController(), budget = new MoveBudget(controller.signal);
  for (let index = 0; index < 100_001; index++) await budget.step();
  const reason = new Error("stop move"); controller.abort(reason);
  await assert.rejects(budget.step(), error => error === reason);
});

test("cross-device move traverses beyond 128 directories", async () => {
  const { fs, left, right } = await pair();
  const path = "/tree" + "/d".repeat(130);
  await mkdirFusePath(left, path, { recursive: true });
  await writeFuseFile(left, path + "/file", Buffer.from("deep"));
  const result = await run("mv", ["/left/tree", "/right/tree"], { fs, cwd: "/" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await contents(right, path + "/file"), "deep");
  await assert.rejects(statFusePath(left, "/tree", {followFinal:false}), { code: "ENOENT" });
});
