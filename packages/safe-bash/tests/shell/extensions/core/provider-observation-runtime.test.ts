import { mkdirFusePath, readFuseFile, renameFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";


import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, FsError, type FuseFileSystem, type FuseFileHandle, type FsOptions } from "@poe-code/safe-fs";
import { openCommandFile } from "../../../../src/contracts/filesystem-descriptor.js";
import { openFileOutput } from "../../../../src/contracts/filesystem-output.js";
import { shellValueBytes } from "../../../../src/contracts/value.js";
import type { ShellExtensionContext } from "../../../../src/shell/extensions.js";
import { Shell } from "../../../../src/shell/shell.js";

type Readiness = "ready" | "blocked" | "unknown";
interface Resource {
  bytes: Uint8Array;
  position: number;
  reads: number;
  writes: number;
  probes: number;
  closes: number;
}

async function provider(options: {
  capability?: boolean | "omitted";
  readiness?: Readiness;
  missingProbe?: boolean;
  unsupportedOpen?: boolean;
  bytes?: Uint8Array;
  probe?: (resource: Resource, options: FsOptions) => Promise<Readiness>;
} = {}) {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/resource", options.bytes ?? Uint8Array.of(255, 0, 97));
  const native = backing;
  const entry = await native.lookup(native.root, new TextEncoder().encode("resource"));
  const resourceInode = entry.ino;
  const resources: Resource[] = [];
  const handles = new Map<FuseFileHandle, Resource>();
  let pathnameStats = 0;
  const metadata = (attr: typeof entry.attr) => ({ ...attr, type: "character" as const, mode: 0o020666 });
  const fs: FuseFileSystem = {
    ...native,
    async lookup(parent, name, forwarded) {
      pathnameStats++;
      const found = await native.lookup(parent, name, forwarded);
      return found.ino === resourceInode ? { ...found, attr: metadata(found.attr) } : found;
    },
    async getattr(ino, fh, forwarded) {
      const attr = await native.getattr(ino, fh, forwarded);
      return ino === resourceInode ? metadata(attr) : attr;
    },
    async open(ino, forwarded = {}) {
      assert.equal(ino, resourceInode, "Observation must retain the admitted inode");
      if (options.unsupportedOpen) throw new FsError("ENOTSUP");
      const { special: ignoredSpecial, ...request } = forwarded;
      const fh = await native.open(ino, request);
      const resource: Resource = { bytes: new Uint8Array(options.bytes ?? Uint8Array.of(255, 0, 97)), position: 0, reads: 0, writes: 0, probes: 0, closes: 0 };
      resources.push(resource);
      handles.set(fh, resource);
      return fh;
    },
    async fileInfo() { return { seekable: false }; },
    async read(ino, fh, _offset, size, forwarded) {
      forwarded?.signal?.throwIfAborted();
      assert.equal(ino, resourceInode);
      const resource = handles.get(fh)!;
      resource.reads++;
      const bytes = resource.bytes.slice(resource.position, resource.position + size);
      resource.position += bytes.length;
      return bytes;
    },
    async write(ino, fh, _offset, bytes, forwarded) {
      forwarded?.signal?.throwIfAborted();
      assert.equal(ino, resourceInode);
      handles.get(fh)!.writes++;
      return bytes.length;
    },
    async release(ino, fh) {
      handles.get(fh)!.closes++;
      handles.delete(fh);
      await native.release(ino, fh);
    },
    async probeRead(ino, fh, forwarded = {}) {
        assert.equal(ino, resourceInode);
        const resource = handles.get(fh)!;
        assert.equal(resource.closes, 0, "Probe must retain the admitted open resource");
        resource.probes++;
        return options.probe ? options.probe(resource, forwarded) : options.readiness ?? "ready";
      },
  };
  if (options.capability === false || options.capability === "omitted" || options.missingProbe) delete fs.probeRead;
  return { fs, backing, resources, pathnameStats: () => pathnameStats };
}

function setup(fs: FuseFileSystem, execute: (context: ShellExtensionContext) => Promise<number>) {
  return new Shell({ fs, extensions: [{ name: "provider-observation", create: () => ({ builtins: [{ name: "inspect", execute }] }) }] });
}

for (const output of [false, true]) test(`dependency control: native handle probe survives command ${output ? "output" : "input"} helper`, async () => {
  const subject = await provider({ readiness: "blocked" });
  const cleanups: (() => void | Promise<void>)[] = [];
  const context = { fs: subject.fs, signal: new AbortController().signal, registerCleanup: (cleanup: () => void | Promise<void>) => { cleanups.push(cleanup); } };
  try {
    const sink = output ? await openFileOutput(context, "/resource", { flag: "w" }) : undefined;
    const descriptor = sink?.descriptor ?? await openCommandFile(context, "/resource", { flag: "r" });
    assert.equal(typeof descriptor.probeRead, "function");
    assert.equal(typeof descriptor.probeRead, "function");
    assert.equal(await descriptor.probeRead!(), "blocked");
    assert.equal(subject.resources[0]!.reads, 0);
    assert.equal(subject.resources[0]!.position, 0);
    if (sink) await sink.finish();
    else await descriptor.release();
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
  assert.equal(subject.resources.length, 1);
  assert.equal(subject.resources[0]!.closes, 1);
});

for (const readable of [false, true]) for (const readiness of ["ready", "blocked", "unknown"] as const) {
  test(`provider observation reaches ${readable ? "read" : "write"} aliases: ${readiness}`, async context => {
    const subject = await provider({ readiness });
    const shell = setup(subject.fs, async invocation => {
      const primary = invocation.input.observe(readable ? 0 : 1);
      const alias = invocation.input.observe(3);
      const beforeStats = subject.pathnameStats();
      assert.equal(primary.readable, readable);
      assert.equal(alias.readable, readable);
      if (!readable) assert.throws(() => invocation.input.borrow(3), { code: "EBADF" });
      assert.deepEqual(await primary.probeRead(), { readiness, timeout: readable ? "honor" : "unknown" });
      assert.deepEqual(await alias.probeRead(), { readiness, timeout: readable ? "honor" : "unknown" });
      assert.equal(await primary.waitRead({ timeoutMs: 0.25 }), readiness === "ready" ? "ready" : "unknown");
      const retained = subject.resources[0]!;
      assert.equal(retained.probes, 3);
      assert.equal(retained.position, 0);
      assert.equal(retained.reads, 0);
      assert.equal(retained.writes, 0);
      assert.equal(subject.pathnameStats(), beforeStats);
      await primary.release();
      await primary.release();
      await assert.rejects(primary.probeRead(), { code: "EBADF" });
      await alias.release();
      assert.equal(retained.closes, 0);
      return 0;
    });
    context.after(() => shell.dispose());
    const result = await shell.exec(readable ? "inspect 3<resource 0<&3" : "inspect 3>resource 1>&3");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(subject.resources.length, 1);
    assert.equal(subject.resources[0]!.closes, 1);
  });
}

for (const readable of [false, true]) for (const capability of [false, "omitted"] as const) {
  test(`nonaffirmative capability ${capability} does not promote ${readable ? "read" : "write"} observation`, async context => {
    const subject = await provider({ capability });
    const shell = setup(subject.fs, async invocation => {
      const observer = invocation.input.observe(readable ? 0 : 1);
      assert.deepEqual(await observer.probeRead(), { readiness: "unknown", timeout: readable ? "honor" : "unknown" });
      assert.equal(await observer.waitRead({ timeoutMs: 0.25 }), "unknown");
      assert.equal(subject.resources[0]!.probes, 0);
      assert.equal(subject.resources[0]!.reads, 0);
      await observer.release();
      return 0;
    });
    context.after(() => shell.dispose());
    const result = await shell.exec(readable ? "inspect <resource" : "inspect >resource");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(subject.resources[0]!.closes, 1);
  });
}

for (const readable of [false, true]) test(`provider observation retains ${readable ? "read" : "write"} identity after namespace replacement`, async context => {
  const subject = await provider();
  const shell = setup(subject.fs, async invocation => {
    const observer = invocation.input.observe(readable ? 0 : 1);
    await renameFusePath(subject.backing, "/resource", "/moved");
    await mkdirFusePath(subject.backing, "/resource");
    const beforeStats = subject.pathnameStats();
    assert.deepEqual(await observer.probeRead(), { readiness: "ready", timeout: readable ? "honor" : "unknown" });
    assert.equal(subject.resources.length, 1);
    assert.equal(subject.resources[0]!.probes, 1);
    assert.equal(subject.pathnameStats(), beforeStats);
    await observer.release();
    return 0;
  });
  context.after(() => shell.dispose());
  const result = await shell.exec(readable ? "inspect <resource" : "inspect >resource");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(subject.resources[0]!.closes, 1);
  assert.deepEqual(await readFuseFile(subject.backing, "/moved"), Uint8Array.of(255, 0, 97));
});

for (const readiness of ["ready", "blocked", "unknown"] as const) test(`nonregular EOF retains input identity and provider readiness: ${readiness}`, async context => {
  const subject = await provider({ bytes: Uint8Array.of(255, 0, 97), readiness });
  const shell = setup(subject.fs, async invocation => {
    const observer = invocation.input.observe(3);
    const borrow = invocation.input.borrow(0);
    const record = await borrow.record();
    assert.deepEqual(shellValueBytes(record.shellValue), Uint8Array.of(255, 0, 97));
    await record.release();
    await borrow.release();
    const retained = subject.resources[0]!;
    assert.equal(retained.reads, 2);
    assert.equal(retained.closes, 0, "EOF and borrowed-reader release must not close the still-bound resource");
    assert.deepEqual(await observer.probeRead(), { readiness, timeout: "honor" });
    assert.equal(retained.probes, 1);
    assert.equal(retained.position, 3);
    assert.equal(retained.reads, 2);
    await observer.release();
    assert.equal(retained.closes, 0);
    return 0;
  });
  context.after(() => shell.dispose());
  const result = await shell.exec("inspect 3<resource 0<&3");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(subject.resources[0]!.closes, 1);
});

for (const readable of [false, true]) test(`missing native provider probe leaves ${readable ? "input" : "output"} readiness unknown`, async context => {
  const subject = await provider({ missingProbe: true });
  const shell = setup(subject.fs, async invocation => {
    const observer = invocation.input.observe(readable ? 0 : 1);
    assert.deepEqual(await observer.probeRead(), { readiness: "unknown", timeout: readable ? "honor" : "unknown" });
    await observer.release();
    return 0;
  });
  context.after(() => shell.dispose());
  const result = await shell.exec(readable ? "inspect <resource" : "inspect >resource");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(subject.resources.length, 1);
  assert.equal(subject.resources[0]!.closes, 1);
});

for (const readable of [false, true]) test(`invalid provider probe is rejected on ${readable ? "input" : "output"}`, async context => {
  const subject = await provider({ async probe() { return Reflect.get({ readiness: "eof" }, "readiness") as Readiness; } });
  const shell = setup(subject.fs, async invocation => {
    const observer = invocation.input.observe(readable ? 0 : 1);
    await assert.rejects(observer.probeRead(), { code: "EIO" });
    await observer.release();
    return 0;
  });
  context.after(() => shell.dispose());
  const result = await shell.exec(readable ? "inspect <resource" : "inspect >resource");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(subject.resources[0]!.closes, 1);
});

for (const readable of [false, true]) for (const reason of [false, 0, "", null]) {
  test(`provider probe preserves root cancellation ${String(reason)} on ${readable ? "input" : "output"}`, async context => {
    const controller = new AbortController();
    const subject = await provider({ async probe(_retained, options) {
      controller.abort(reason);
      options.signal!.throwIfAborted();
      assert.fail("Probe cancellation must be forwarded");
    } });
    const shell = setup(subject.fs, async invocation => {
      const observer = invocation.input.observe(readable ? 0 : 1);
      await observer.probeRead();
      assert.fail("Provider cancellation must prevent successful observation");
    });
    context.after(() => shell.dispose());
    await assert.rejects(shell.exec(readable ? "inspect <resource" : "inspect >resource", { signal: controller.signal }), error => Object.is(error, reason));
    assert.equal(subject.resources[0]!.probes, 1);
    assert.equal(subject.resources[0]!.closes, 1);
  });
}

for (const readable of [false, true]) test(`observer release drains admitted ${readable ? "input" : "output"} provider probe without closing its binding`, async context => {
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  const subject = await provider({ async probe(_retained, options) {
    entered();
    await gate;
    options.signal!.throwIfAborted();
    return "ready";
  } });
  const shell = setup(subject.fs, async invocation => {
    const observer = invocation.input.observe(readable ? 0 : 1);
    const probing = observer.probeRead();
    const settled = probing.then(() => {}, () => {});
    try {
      await Promise.race([started, settled.then(() => { assert.fail("Observation settled without reaching the advertised provider probe"); })]);
      let released = false;
      const releasing = observer.release().then(() => { released = true; });
      await Promise.resolve();
      assert.equal(released, false, "Release must join the admitted provider operation");
      assert.equal(subject.resources[0]!.closes, 0);
      finish();
      await assert.rejects(probing, { code: "EBADF" });
      await releasing;
      assert.equal(subject.resources[0]!.closes, 0, "An observation lease is not the FD owner");
      await assert.rejects(observer.probeRead(), { code: "EBADF" });
      return 0;
    } finally {
      finish();
      await settled;
      await observer.release();
    }
  });
  context.after(() => shell.dispose());
  const result = await shell.exec(readable ? "inspect <resource" : "inspect >resource");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(subject.resources[0]!.closes, 1);
});

for (const source of ["inspect", "bash -c inspect", "sh -c inspect"]) test(`buffered unread bytes outrank blocked provider through ${source}`, async context => {
  const subject = await provider({ readiness: "blocked", bytes: Uint8Array.of(97, 10, 255, 0, 98) });
  const shell = setup(subject.fs, async invocation => {
    const borrow = invocation.input.borrow(0);
    const first = await borrow.record();
    assert.deepEqual(shellValueBytes(first.shellValue), Uint8Array.of(97, 10));
    await first.release();
    await borrow.release();
    const observer = invocation.input.observe(0);
    assert.deepEqual(await observer.probeRead(), { readiness: "ready", timeout: "honor" });
    assert.equal(await observer.waitRead({ timeoutMs: 0.25 }), "ready");
    const retained = subject.resources[0]!;
    assert.equal(retained.probes, 0);
    assert.equal(retained.reads, 1);
    assert.equal(retained.position, 5);
    const alias = invocation.input.borrow(3);
    const remaining = await alias.record();
    assert.deepEqual(shellValueBytes(remaining.shellValue), Uint8Array.of(255, 0, 98));
    await remaining.release();
    await alias.release();
    assert.deepEqual(await observer.probeRead(), { readiness: "blocked", timeout: "honor" });
    assert.equal(retained.probes, 1);
    assert.equal(retained.closes, 0);
    await observer.release();
    return 0;
  });
  context.after(() => shell.dispose());
  const result = await shell.exec(`${source} 3<resource 0<&3`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(subject.resources.length, 1);
  assert.equal(subject.resources[0]!.closes, 1);
});

test("unsupported native open refuses acquisition before any fallback or invocation", async context => {
  const subject = await provider({ unsupportedOpen: true });
  let entered = false;
  const shell = setup(subject.fs, async () => { entered = true; return 0; });
  context.after(() => shell.dispose());
  const result = await shell.exec("inspect <resource");
  assert.equal(result.exitCode, 1, result.stderr);
  assert.equal(entered, false);
  assert.equal(subject.resources.length, 0);
});

for (const capability of [false, "omitted"] as const) test(`terminal EOF remains locally ready without advertised observation: ${capability}`, async context => {
  const subject = await provider({ capability, readiness: "blocked" });
  const shell = setup(subject.fs, async invocation => {
    const observer = invocation.input.observe(0);
    assert.deepEqual(await observer.probeRead(), { readiness: "unknown", timeout: "honor" });
    const borrow = invocation.input.borrow(0);
    const record = await borrow.record();
    assert.deepEqual(shellValueBytes(record.shellValue), Uint8Array.of(255, 0, 97));
    await record.release();
    await borrow.release();
    assert.deepEqual(await observer.probeRead(), { readiness: "ready", timeout: "honor" });
    assert.equal(await observer.waitRead({ timeoutMs: 0.25 }), "ready");
    assert.equal(subject.resources[0]!.probes, 0);
    assert.equal(subject.resources[0]!.closes, 0);
    await observer.release();
    return 0;
  });
  context.after(() => shell.dispose());
  const result = await shell.exec("inspect <resource");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(subject.resources[0]!.closes, 1);
});
