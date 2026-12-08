import assert from "node:assert/strict";
import test from "node:test";
import { openFuseFile } from "@poe-code/safe-fs/runtime-core";
import { CommandRegistry } from "../../src/contracts/index.js";
import { MemoryFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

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
  const shell = new Shell({ fs: new MemoryFileSystem().fuse!, commands });
  t.after(() => shell.dispose());
  const result = await shell.exec("parent");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(acquired > 0);
  assert.equal(acquired, released);
  assert.equal(position, 2);
});

test("/dev/stdout append preserves the writer receipt across a concurrent append", async t => {
  const memory = new MemoryFileSystem();
  await memory.writeFile("/file", new TextEncoder().encode("old"));
  const backing = memory.fuse!;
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
  assert.equal(new TextDecoder().decode(await memory.readFile("/file")), "oldabb");
});
