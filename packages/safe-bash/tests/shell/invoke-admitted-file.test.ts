import { openFuseFile, readFuseFile, resolveFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";


import assert from "node:assert/strict";
import test from "node:test";

import { CommandRegistry, FsError, toByteSource } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { descriptorFileSystem } from "../../src/shell/descriptor-filesystem.js";

test("invoke exposes borrowed admitted files as seekable /dev/fd operands", async t => {
  let acquired = 0, released = 0, position = 0;
  const identity = {};
  const commands = new CommandRegistry([
    { name: "parent", execute: context => context.invoke!("child", [], { admittedHandles: {
      async acquire(fd, rights) {
        assert.equal(fd, 19);
        assert.ok(!rights.includes("write"));
        acquired++;
        let closed = false;
        return { identity, get position() { return position; },
          async stat() { return { type: "file" as const, size: 3n, mode: 0o100600 }; },
          async fileInfo() { return { seekable: true }; },
          async seek(offset) { assert.equal(closed, false); position = offset; },
          async read(count) { assert.equal(closed, false); const value = Uint8Array.of(1, 2, 3).slice(position, position + count); position += value.length; return { done: !value.length, value }; },
          async close() { if (!closed) { closed = true; released++; } },
        };
      },
    } }) },
    { name: "child", async execute(context) {
      const file = await openFuseFile(context.fs, "/dev/fd/19", { flag: "r", signal: context.signal });
      try {
        assert.equal((await context.fs.fileInfo!(file.ino, file.fh)).seekable, true);
        assert.deepEqual(await context.fs.read(file.ino, file.fh, 2n, 1), Uint8Array.of(3));
        assert.deepEqual(await context.fs.read(file.ino, file.fh, 0n, 2), Uint8Array.of(1, 2));
      } finally { await file.release(); }
      return { exitCode: 0 };
    } },
  ]);
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands });
  t.after(() => shell.dispose());
  const result = await shell.exec("parent");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(acquired > 0);
  assert.equal(acquired, released);
  assert.equal(position, 2);
});

for (const seekable of [true, false]) {
  test(`admitted descriptors preserve native ${seekable ? "seekable character" : "nonseekable regular"} metadata`, async t => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/source", Uint8Array.of(1, 2, 3));
    const backing = memory;
    const fs = { ...backing,
      async lookup(...args: Parameters<typeof backing.lookup>) {
        const entry = await backing.lookup(...args);
        return { ...entry, attr: { ...entry.attr, ...(seekable ? { type: "character" as const, mode: 0o020600 } : {}) } };
      },
      async getattr(...args: Parameters<typeof backing.getattr>) {
        const attr = await backing.getattr(...args);
        return seekable && attr.type === "file" ? { ...attr, type: "character" as const, mode: 0o020600 } : attr;
      },
      async open(ino: Parameters<typeof backing.open>[0], options: Parameters<typeof backing.open>[1]) {
        const native = { ...options };
        delete native.special;
        return backing.open(ino, native);
      },
      async fileInfo() { return { seekable }; },
      async seekEnd() { if (!seekable) throw new FsError("ESPIPE"); return 71n; },
      async probeRead() { return "blocked" as const; },
    };
    const commands = new CommandRegistry([
      { name: "parent", async execute(context) {
        if (!seekable) {
          const lease = await context.admittedHandles!.acquire(3, ["read"], context.signal);
          try { assert.deepEqual((await lease.read!(1, context.signal)).value, Uint8Array.of(1)); }
          finally { await lease.close(); }
        }
        return context.invoke!("child", [], { admittedHandles: {
          acquire(fd, rights, signal) { assert.equal(fd, 19); return context.admittedHandles!.acquire(3, rights, signal); },
        } });
      } },
      { name: "child", async execute(context) {
        const file = await openFuseFile(context.fs, "/dev/fd/19", { flag: "r", signal: context.signal });
        try {
          assert.deepEqual(await context.fs.fileInfo!(file.ino, file.fh), { seekable });
          assert.equal(await context.fs.probeRead!(file.ino, file.fh), "blocked");
          if (seekable) {
            assert.equal(await context.fs.seekEnd!(file.ino, file.fh), 71n);
            assert.deepEqual(await context.fs.read(file.ino, file.fh, 2n, 1), Uint8Array.of(3));
          } else {
            await assert.rejects(context.fs.seekEnd!(file.ino, file.fh), { code: "ESPIPE" });
            assert.deepEqual(await context.fs.read(file.ino, file.fh, 0n, 1), Uint8Array.of(2));
            await assert.rejects(context.fs.read(file.ino, file.fh, 0n, 1), { code: "ESPIPE" });
          }
        } finally { await file.release(); }
        return { exitCode: 0 };
      } },
    ]);
    const shell = new Shell({ fs, commands });
    t.after(() => shell.dispose());
    const result = await shell.exec("parent 3< /source");
    assert.equal(result.exitCode, 0, result.stderr);
  });
}

for (const phase of [1, 2]) {
  for (const primary of [new Error("metadata failed"), undefined, null]) {
    test(`admitted metadata phase ${phase} preserves ${String(primary)} over close failure`, async () => {
      const cleanup = new Error("lease cleanup failed");
      const failures: unknown[] = [];
      let observations = 0;
      const fs = descriptorFileSystem(createMemoryFuseFileSystem(), {
        stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
        admittedHandles: { async acquire() {
          let failed = false;
          return { identity: {},
            async stat() { return { type: "file" as const, size: 0n }; },
            async fileInfo() {
              if (++observations === phase) { failed = true; throw primary; }
              return { seekable: false };
            },
            async close() { if (failed) throw cleanup; },
          };
        } },
      }, Infinity, () => { throw new Error("input limit"); }, failures);
      const entry = await resolveFusePath(fs, "/dev/fd/19");
      try {
        await assert.rejects(fs.open(entry.ino, { access: "read" }), error => Object.is(error, primary));
        assert.deepEqual(failures, [cleanup]);
      } finally { await entry.forget(); await fs.destroy(); }
    });
  }
}

for (const phase of ["inspection", "inspection-close", "lease"] as const) {
  test(`admitted metadata cancellation during ${phase} drains leases before further admission`, async () => {
    const controller = new AbortController();
    const cancelled = new Error("cancel metadata acquisition");
    const failures: unknown[] = [];
    let acquired = 0, released = 0, observations = 0;
    const fs = descriptorFileSystem(createMemoryFuseFileSystem(), {
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
      admittedHandles: { async acquire() {
        controller.signal.throwIfAborted();
        acquired++;
        let observed = false;
        return { identity: {},
          async stat() { return { type: "file" as const, size: 0n }; },
          async fileInfo() {
            observed = true;
            observations++;
            if (phase === "inspection" || phase === "lease" && observations === 2) controller.abort(cancelled);
            return { seekable: false };
          },
          async close() { released++; if (observed && phase === "inspection-close") controller.abort(cancelled); },
        };
      } },
    }, Infinity, () => { throw new Error("input limit"); }, failures);
    const entry = await resolveFusePath(fs, "/dev/fd/19");
    const initial = acquired;
    try {
      await assert.rejects(fs.open(entry.ino, { access: "read", signal: controller.signal }), error => error === cancelled);
      assert.equal(acquired - initial, phase === "lease" ? 2 : 1);
      assert.equal(released, acquired);
      assert.deepEqual(failures, []);
    } finally { await entry.forget(); await fs.destroy(); }
  });
}

test("admitted I/O uses metadata from its retained lease when discovery metadata changes", async () => {
  const failures: unknown[] = [];
  const fs = descriptorFileSystem(createMemoryFuseFileSystem(), {
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
    admittedHandles: { async acquire(_fd, rights) {
      const retained = rights.includes("read");
      return { identity: {},
        async stat() { return { type: "file" as const, size: 1n }; },
        async fileInfo() { return { seekable: !retained }; },
        async seek() { assert.fail("the retained stream must not be repositioned"); },
        async read() { return { done: false as const, value: Uint8Array.of(7) }; },
        async close() {},
      };
    } },
  }, Infinity, () => { throw new Error("input limit"); }, failures);
  const file = await openFuseFile(fs, "/dev/fd/19", { flag: "r" });
  try {
    assert.deepEqual(await fs.fileInfo!(file.ino, file.fh), { seekable: false });
    assert.deepEqual(await fs.read(file.ino, file.fh, 0n, 1), Uint8Array.of(7));
    await assert.rejects(fs.read(file.ino, file.fh, 0n, 1), { code: "ESPIPE" });
    assert.deepEqual(failures, []);
  } finally { await file.release(); await fs.destroy(); }
});

for (const readiness of [undefined, "unknown", "ready"] as const) {
  test(`admitted descriptor preserves ${readiness ?? "unsupported"} observation without deriving metadata`, async t => {
    let acquired = 0, released = 0;
    const commands = new CommandRegistry([
      { name: "parent", execute: context => context.invoke!("child", [], { admittedHandles: {
        async acquire(fd, rights) {
          assert.equal(fd, 19);
          assert.ok(!rights.includes("seek"));
          acquired++;
          return { identity: {},
            async stat() { return { type: "file" as const, size: 900n, mode: 0o100600 }; },
            ...(readiness === undefined ? {} : { async probeRead() { return readiness; } }),
            async read() { return { done: true as const, value: undefined }; },
            async close() { released++; },
          };
        },
      } }) },
      { name: "child", async execute(context) {
        const file = await openFuseFile(context.fs, "/dev/fd/19", { flag: "r", signal: context.signal });
        try {
          await assert.rejects(context.fs.fileInfo!(file.ino, file.fh), { code: "ENOTSUP" });
          await assert.rejects(context.fs.seekEnd!(file.ino, file.fh), { code: "ENOTSUP" });
          if (readiness === undefined) await assert.rejects(context.fs.probeRead!(file.ino, file.fh), { code: "ENOTSUP" });
          else assert.equal(await context.fs.probeRead!(file.ino, file.fh), readiness);
          assert.deepEqual(await context.fs.read(file.ino, file.fh, 0n, 1), new Uint8Array());
          await assert.rejects(context.fs.read(file.ino, file.fh, 1n, 1), { code: "ENOTSUP" });
        } finally { await file.release(); }
        return { exitCode: 0 };
      } },
    ]);
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands });
    t.after(() => shell.dispose());
    const result = await shell.exec("parent");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(acquired, released);
  });
}

test("/dev/stdout append preserves the writer receipt across a concurrent append", async t => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/file", new TextEncoder().encode("old"));
  const backing = memory;
  let entered!: () => void, resume!: () => void;
  const appended = new Promise<void>(resolve => { entered = resolve; });
  const held = new Promise<void>(resolve => { resume = resolve; });
  let calls = 0;
  const fs = { ...backing, async append(...args: Parameters<NonNullable<typeof backing.append>>) {
    const receipt = await backing.append!(...args);
    if (++calls === 1) { entered(); await held; }
    return receipt;
  } };
  const commands = new CommandRegistry([{ name: "append", async execute(context) {
    const file = await openFuseFile(context.fs, "/dev/stdout", { flag: "a", signal: context.signal });
    try {
      const pending = context.fs.append!(file.ino, file.fh, Uint8Array.of(97));
      await appended;
      const concurrent = await openFuseFile(backing, "/file", { flag: "a" });
      try { assert.deepEqual(await backing.append!(concurrent.ino, concurrent.fh, Uint8Array.of(98, 98)), { count: 2, position: 6n }); }
      finally { await concurrent.release(); }
      resume();
      assert.deepEqual(await pending, { count: 1, position: 4n });
      return { exitCode: 0 };
    } finally { resume(); await file.release(); }
  } }]);
  const shell = new Shell({ fs, commands });
  t.after(() => shell.dispose());
  const result = await shell.exec("append >> /file");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(memory, "/file")), "oldabb");
});
