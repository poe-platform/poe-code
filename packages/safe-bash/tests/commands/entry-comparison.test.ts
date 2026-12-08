import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "../../src/contracts/index.js";
import { resolveFusePath, type FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { compareObservedEntries } from "../../src/commands/copy-identity.js";
import { fixture, run } from "./helpers.js";

function proxy(base: FuseFileSystem, methods: Partial<FuseFileSystem>): FuseFileSystem {
  return new Proxy(base, { get(target, key) {
    const owner = Object.hasOwn(methods, key) ? methods : target, value: unknown = Reflect.get(owner, key);
    return typeof value === "function" ? value.bind(owner) : value;
  } });
}

for (const relation of [true, false, undefined]) {
  test(`comparison queries retained native identity once: ${String(relation)}`, async () => {
    const base = await fixture({ source: "one", target: "two" });
    const controller = new AbortController();
    let calls = 0;
    const fs = proxy(base.fuse!, { async sameInode(left, right, options) {
      calls++;
      assert.equal((await base.fuse!.getattr(left)).size, 3n);
      assert.equal((await base.fuse!.getattr(right)).size, 3n);
      assert.equal(options?.signal, controller.signal);
      return relation;
    } });
    assert.equal(await compareObservedEntries(fs, "/work/source", fs, "/work/target", { signal: controller.signal }),
      relation === undefined ? "unknown" : relation ? "same" : "distinct");
    assert.equal(calls, 1);
  });
}

test("different filesystem views remain unknown without invoking either authority", async () => {
  const base = await fixture();
  const methods = { async lookup(): Promise<never> { throw new Error("must not resolve across views"); } };
  const left = proxy(base.fuse!, methods), right = proxy(base.fuse!, methods);
  assert.equal(await compareObservedEntries(left, "/source", right, "/target"), "unknown");
});

test("without a native comparison authority only identical retained inode tokens prove identity", async () => {
  const base = await fixture({ source: "one", target: "two" });
  await base.link("/work/source", "/work/alias");
  const fs = new Proxy(base.fuse!, { get(target, key) {
    if (key === "sameInode") return undefined;
    const value: unknown = Reflect.get(target, key);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  assert.equal(await compareObservedEntries(fs, "/work/source", fs, "/work/alias"), "same");
  assert.equal(await compareObservedEntries(fs, "/work/source", fs, "/work/target"), "unknown");
});

for (const code of ["ENOENT", "EACCES", "EIO"] as const) test(`comparison preserves ${code} and retires both observations`, async () => {
  const base = await fixture({ source: "one", target: "two" });
  const error = new FsError(code);
  let retained = 0;
  const fs = proxy(base.fuse!, {
    async lookup(...args) { const entry = await base.fuse!.lookup(...args); retained++; return entry; },
    async forget(ino, count) { retained -= count; await base.fuse!.forget(ino, count); },
    async sameInode() { throw error; },
  });
  await assert.rejects(compareObservedEntries(fs, "/work/source", fs, "/work/target"), actual => actual === error);
  assert.equal(retained, 0);
});

for (const invalid of [null, 0, "distinct", {}]) test(`invalid native identity result ${typeof invalid} fails closed`, async () => {
  const base = await fixture({ source: "one", target: "two" });
  const fs = proxy(base.fuse!, { async sameInode() { return invalid as boolean; } });
  await assert.rejects(compareObservedEntries(fs, "/work/source", fs, "/work/target"), { code: "EIO" });
});

test("failed peer resolution retires the first observation", async () => {
  const base = await fixture({ source: "one" });
  let retained = 0;
  const fs = proxy(base.fuse!, {
    async lookup(...args) { const entry = await base.fuse!.lookup(...args); retained++; return entry; },
    async forget(ino, count) { retained -= count; await base.fuse!.forget(ino, count); },
  });
  await assert.rejects(compareObservedEntries(fs, "/work/source", fs, "/work/missing"), { code: "ENOENT" });
  assert.equal(retained, 0);
});

test("aborted native comparison cannot authorize mutation", async () => {
  const base = await fixture({ source: "one", target: "two" });
  const controller = new AbortController(), reason = new Error("cancel authority");
  const fs = proxy(base.fuse!, { async sameInode() { controller.abort(reason); return false; } });
  await assert.rejects(compareObservedEntries(fs, "/work/source", fs, "/work/target", { signal: controller.signal }), error => error === reason);
});

test("aborting while acquiring native comparison prevents dispatch", async () => {
  const base = await fixture({ source: "one", target: "two" });
  const controller = new AbortController(), reason = new Error("cancel comparison acquisition");
  let calls = 0, acquisitions = 0;
  const fs = new Proxy(base.fuse!, { get(target, key) {
    if (key === "sameInode") {
      acquisitions++;
      controller.abort(reason);
      return async () => { calls++; return false; };
    }
    const value: unknown = Reflect.get(target, key);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  await assert.rejects(compareObservedEntries(fs, "/work/source", fs, "/work/target", { signal: controller.signal }), error => error === reason);
  assert.equal(acquisitions, 1);
  assert.equal(calls, 0);
});

for (const relation of [true, false, undefined]) test(`cross-device move checks native identity before copy/delete: ${String(relation)}`, async context => {
  const base = await fixture({ source: "source bytes", target: "old target" });
  const source = await resolveFusePath(base.fuse!, "/work/source"), target = await resolveFusePath(base.fuse!, "/work/target");
  context.after(async () => { await source.forget(); await target.forget(); });
  let publications = 0, removals = 0;
  const fs = proxy(base.fuse!, {
    async rename() { throw new FsError("EXDEV"); },
    async sameInode(left, right, options) {
      if (left === source.ino && right === target.ino || left === target.ino && right === source.ino) return relation;
      return base.fuse!.sameInode!(left, right, options);
    },
    async publish(...args) { publications++; return base.fuse!.publish!(...args); },
    async unlink(...args) { removals++; return base.fuse!.unlink!(...args); },
  });
  const result = await run("mv", ["source", "target"], { fs });
  if (relation === false) {
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(publications, 1); assert.equal(removals, 1);
    await assert.rejects(base.stat("/work/source"), { code: "ENOENT" });
    assert.equal(Buffer.from(await base.readFile("/work/target")).toString(), "source bytes");
  } else {
    assert.equal(result.exitCode, 1, result.stderr);
    assert.equal(publications, 0); assert.equal(removals, 0);
    assert.equal(Buffer.from(await base.readFile("/work/source")).toString(), "source bytes");
    assert.equal(Buffer.from(await base.readFile("/work/target")).toString(), "old target");
  }
});

for (const command of ["cp", "mv"]) for (const args of [[], ["-u"], ["-f"]]) {
  test(`${command} ${args.join(" ")} rejects a native hardlink alias before content work`, async () => {
    const base = await fixture({ source: "source bytes" });
    await base.link("/work/source", "/work/target");
    const fs = proxy(base.fuse!, {
      async write(): Promise<never> { throw new Error("must not write alias"); },
      async rename(): Promise<never> { throw new Error("must not rename alias"); },
      async unlink(): Promise<never> { throw new Error("must not unlink alias"); },
    });
    const result = await run(command, [...args, "source", "target"], { fs });
    assert.equal(result.exitCode, 1, result.stderr);
    assert.match(result.stderr, /same file/u);
    assert.equal(Buffer.from(await base.readFile("/work/source")).toString(), "source bytes");
    assert.equal(Buffer.from(await base.readFile("/work/target")).toString(), "source bytes");
  });
}

test("cp -f retries a refused destination with exclusive native creation", async context => {
  const base = await fixture({ source: "source bytes", target: "old target" });
  const target = await resolveFusePath(base.fuse!, "/work/target");
  context.after(() => target.forget());
  let refused = 0, created = 0;
  const fs = proxy(base.fuse!, {
    async open(ino, options) {
      if (ino === target.ino && options?.access === "write") { refused++; throw new FsError("EACCES"); }
      return base.fuse!.open(ino, options);
    },
    async create(parent, name, options) {
      created++;
      assert.equal(options.flag, "wx");
      return base.fuse!.create!(parent, name, options);
    },
  });
  const result = await run("cp", ["-f", "source", "target"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(refused, 1); assert.equal(created, 1);
  assert.equal(Buffer.from(await base.readFile("/work/target")).toString(), "source bytes");
});
