import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";


import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, FsError, type FuseFileSystem, type FuseFileHandle, type FsOptions } from "@poe-code/safe-fs";
import { prepareFileInput } from "../../../../src/shell/input.js";
import { Budget, defaultLimits } from "../../../../src/shell/runtime.js";
import { Shell } from "../../../../src/shell/shell.js";
import type { ShellExtensionContext } from "../../../../src/shell/extensions.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(accept => { resolve = accept; });
  return { promise, resolve };
}

async function provider(options: {
  readonly probe?: (options: FsOptions) => Promise<"ready" | "blocked" | "unknown">;
  readonly malformed?: "rejected metadata" | "throw undefined";
} = {}) {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/device", Uint8Array.of(255, 0, 97, 10));
  const native = backing;
  const entry = await native.lookup(native.root, new TextEncoder().encode("device"));
  const handles = new Set<FuseFileHandle>();
  const counters = { opens: 0, reads: 0, writes: 0, probes: 0, closes: 0 };
  const metadata = (attr: typeof entry.attr) => ({ ...attr, type: "character" as const, mode: 0o020666 });
  const fs: FuseFileSystem = {
    ...native,
    async lookup(parent, name, forwarded) {
      const found = await native.lookup(parent, name, forwarded);
      return found.ino === entry.ino ? { ...found, attr: metadata(found.attr) } : found;
    },
    async getattr(ino, fh, forwarded) {
      const attr = await native.getattr(ino, fh, forwarded);
      return ino === entry.ino ? metadata(attr) : attr;
    },
    async open(ino, request = {}) {
      assert.equal(ino, entry.ino);
      const { special: ignoredSpecial, ...forwarded } = request;
      const fh = await native.open(ino, forwarded);
      counters.opens++;
      handles.add(fh);
      return fh;
    },
    async fileInfo(ino, fh) {
      assert.equal(ino, entry.ino);
      assert.ok(handles.has(fh));
      if (options.malformed === "throw undefined") throw undefined;
      if (options.malformed === "rejected metadata") throw new FsError("EIO");
      return { seekable: false };
    },
    async read() { counters.reads++; throw new Error("Observation must not consume descriptor bytes"); },
    async write() { counters.writes++; throw new Error("Observation must not write descriptor bytes"); },
    async release(ino, fh) {
      assert.ok(handles.delete(fh));
      counters.closes++;
      await native.release(ino, fh);
    },
    async probeRead(ino, fh, forwarded = {}) {
      assert.equal(ino, entry.ino);
      assert.ok(handles.has(fh));
      counters.probes++;
      return options.probe ? options.probe(forwarded) : "ready";
    },
  };
  return { fs, counters };
}

function shellFor(fs: FuseFileSystem, execute: (context: ShellExtensionContext) => Promise<number>) {
  return new Shell({ fs, limits: { maxWallClockMs: 2000 }, extensions: [{
    name: "independent-provider-observation",
    create: () => ({ builtins: [{ name: "inspectfd", execute }] }),
  }] });
}

for (const access of ["read", "write"] as const) {
  for (const reason of [undefined, null, false, 0, ""]) {
    test(`native provider review: ${access} preserves genuine ${String(reason)} without poisoning alias observation`, { timeout: 2500 }, async context => {
      let reject = true;
      const subject = await provider({ async probe() {
        if (reject) { reject = false; throw reason; }
        return "ready";
      } });
      const shell = shellFor(subject.fs, async invocation => {
        assert.throws(() => invocation.input.observe(3), { code: "EBADF" });
        const observer = invocation.input.observe(4);
        try {
          assert.equal(observer.readable, access === "read");
          await assert.rejects(observer.probeRead(), error => Object.is(error, reason));
          assert.equal(invocation.signal.aborted, false);
          assert.equal(subject.counters.closes, 0);
          assert.deepEqual(await observer.probeRead(), { readiness: "ready", timeout: access === "read" ? "honor" : "unknown" });
        } finally { await observer.release(); }
        assert.equal(subject.counters.closes, 0);
        const next = invocation.input.observe(4);
        try { assert.deepEqual(await next.probeRead(), { readiness: "ready", timeout: access === "read" ? "honor" : "unknown" }); }
        finally { await next.release(); }
        return 0;
      });
      context.after(() => shell.dispose());
      const result = await shell.exec(access === "read" ? "inspectfd 3<device 4<&3 3<&-" : "inspectfd 3>device 4>&3 3>&-");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      assert.deepEqual(subject.counters, { opens: 1, reads: 0, writes: 0, probes: 3, closes: 1 });
    });
  }

  test(`native provider review: ${access} wait captures a local signal and joins the provider without retiring the FD`, { timeout: 2500 }, async context => {
    const entered = deferred();
    const release = deferred();
    const original = new AbortController();
    const replacement = new AbortController();
    let selectedSignal = original.signal;
    let gets = 0;
    let calls = 0;
    const subject = await provider({ async probe(supplied) {
      if (++calls === 1) {
        entered.resolve();
        await release.promise;
        supplied.signal?.throwIfAborted();
      }
      return "ready";
    } });
    const shell = shellFor(subject.fs, async invocation => {
      const observer = invocation.input.observe(4);
      const waiting = observer.waitRead({ timeoutMs: 1000, get signal() { gets++; return selectedSignal; } });
      const settled = waiting.then(() => {}, () => {});
      try {
        await Promise.race([entered.promise, settled.then(() => { throw new Error("Provider probe was not entered"); })]);
        selectedSignal = replacement.signal;
        original.abort(false);
        assert.equal(subject.counters.closes, 0);
        release.resolve();
        await assert.rejects(waiting, reason => Object.is(reason, false));
        assert.equal(gets, 1);
        assert.equal(invocation.signal.aborted, false);
        assert.deepEqual(await observer.probeRead(), { readiness: "ready", timeout: access === "read" ? "honor" : "unknown" });
      } finally {
        release.resolve();
        await settled;
        await observer.release();
      }
      assert.equal(subject.counters.closes, 0);
      return 0;
    });
    context.after(async () => { release.resolve(); await shell.dispose(); });
    const result = await shell.exec(access === "read" ? "inspectfd 3<device 4<&3 3<&-" : "inspectfd 3>device 4>&3 3>&-");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.deepEqual(subject.counters, { opens: 1, reads: 0, writes: 0, probes: 2, closes: 1 });
  });
}

for (const malformed of ["rejected metadata", "throw undefined"] as const) {
  test(`native provider review: retained acquisition failure ${malformed} drains the handle without fallback`, { timeout: 2500 }, async () => {
    const subject = await provider({ malformed });
    const budget = new Budget({ ...defaultLimits, maxWallClockMs: 2000 });
    const cleanups: (() => void | Promise<void>)[] = [];
    try {
      const opening = prepareFileInput({ fs: subject.fs, signal: budget.signal, registerCleanup(cleanup) { cleanups.push(cleanup); } }, "/device", budget);
      if (malformed === "throw undefined") await assert.rejects(opening, reason => Object.is(reason, undefined));
      else await assert.rejects(opening, { code: "EIO" });
      assert.deepEqual(subject.counters, { opens: 1, reads: 0, writes: 0, probes: 0, closes: 1 });
    } finally {
      try { await Promise.all(cleanups.map(close => close())); }
      finally { budget.close(); budget.values.close(); }
    }
  });
}
