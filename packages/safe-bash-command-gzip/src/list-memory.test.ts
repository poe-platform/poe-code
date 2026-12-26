import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { ByteSource, CommandContext } from "safe-bash-contracts";
import { DecodedBudget } from "safe-bash-compression-engine/stream";
import { gzipListEntry } from "./list.js";
import { chunks, helloMember, run } from "./test-helpers.js";

function context(stdin: ByteSource): CommandContext {
  return {
    command: "gzip", args: ["-l"], stdin, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdout: { async write() {} }, stderr: { async write() {} },
  };
}

test("gzip listing admits trailer memory before allocating it", async t => {
  const reason = new Error("trailer memory denied");
  let reservations = 0;
  let allocations = 0;
  const ctx = context(chunks(helloMember));
  t.after(() => ctx.fs.destroy());
  t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
    construct(target, args) {
      if (args[0] === 8) allocations++;
      return Reflect.construct(target, args);
    },
  }));
  await assert.rejects(gzipListEntry({ ...ctx, memoryBudget: {
    reserve(bytes) {
      reservations++;
      assert.equal(bytes, 8);
      assert.equal(allocations, 0);
      throw reason;
    },
  } }, { source: "-", fs: ctx.fs, async release() {} }, new DecodedBudget(0)), error => error === reason);
  assert.equal(reservations, 1);
  assert.equal(allocations, 0);
});

for (const outcome of ["success", "truncated", "read failure", "cancelled"] as const) {
  test(`gzip listing retains eight trailer bytes through scanning and releases them after ${outcome}`, async t => {
    const controller = new AbortController();
    const reason = new Error(outcome);
    let live = 0, reservations = 0, releases = 0, closed = 0;
    const stdin = (async function* () {
      try {
        assert.equal(live, 0);
        yield helloMember.subarray(0, 10);
        assert.equal(live, 8);
        if (outcome === "truncated") return;
        if (outcome === "read failure") throw reason;
        if (outcome === "cancelled") controller.abort(reason);
        // Invalid DEFLATE bytes still list successfully: this path must not inflate.
        yield Uint8Array.of(255, 255);
        for (const byte of helloMember.subarray(-8)) {
          assert.equal(live, 8);
          yield Uint8Array.of(byte);
        }
        assert.equal(live, 8);
      } finally { closed++; }
    })();
    const ctx = context(stdin);
    t.after(() => ctx.fs.destroy());
    const pending = gzipListEntry({ ...ctx, signal: controller.signal, memoryBudget: {
      reserve(bytes) {
        assert.equal(bytes, 8);
        reservations++;
        live += bytes;
        return () => { releases++; live -= bytes; };
      },
    } }, { source: "-", fs: ctx.fs, async release() {} }, new DecodedBudget(0));
    if (outcome === "success") {
      assert.deepEqual(await pending, { compressed: 20, uncompressed: 6, overhead: 18, crc: 0x363a3020, mtime: 0 });
    } else if (outcome === "truncated") {
      await assert.rejects(pending, { message: "unexpected end of file" });
    } else {
      await assert.rejects(pending, error => error === reason);
    }
    assert.equal(reservations, 1);
    assert.equal(releases, 1);
    assert.equal(live, 0);
    assert.equal(closed, 1);
  });
}

test("gzip -l preserves its output with admitted trailer memory", async () => {
  const reservations: number[] = [];
  let live = 0;
  const result = await run("gzip", ["-l"], chunks(helloMember), { memoryBudget: {
    reserve(bytes) {
      reservations.push(bytes);
      live += bytes;
      return () => { live -= bytes; };
    },
  } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.toString(), "         compressed        uncompressed  ratio uncompressed_name\n"
    + "                 26                   6 -33.3% stdout\n");
  assert.ok(reservations.includes(8));
  assert.equal(live, 0);
});

for (const outcome of ["success", "truncated", "too long", "denied"] as const) {
  test(`gzip -lN bounds and releases saved-name memory after ${outcome}`, async t => {
    const fixed = Buffer.from(helloMember.subarray(0, 10));
    fixed[3] = 8;
    const member = Buffer.concat([fixed, Buffer.alloc(outcome === "too long" ? 256 : 255, 65),
      ...(outcome === "truncated" ? [] : [Buffer.from([0]), helloMember.subarray(10)])]);
    let live = 0, closed = 0;
    const reason = new Error("name memory denied");
    const ctx = context((async function* () {
      try { yield member; } finally { closed++; }
    })());
    t.after(() => ctx.fs.destroy());
    const reservations: number[] = [];
    const pending = gzipListEntry({ ...ctx, memoryBudget: {
      reserve(bytes) {
        reservations.push(bytes);
        if (outcome === "denied") throw reason;
        live += bytes;
        return () => { live -= bytes; };
      },
    } }, { source: "-", fs: ctx.fs, async release() {} }, new DecodedBudget(0), true);
    if (outcome === "success") {
      const entry = await pending;
      assert.ok("name" in entry);
      assert.equal(entry.name, "A".repeat(255));
    }
    else if (outcome === "denied") await assert.rejects(pending, error => error === reason);
    else await assert.rejects(pending, { message: outcome === "truncated" ? "unexpected end of file" : "gzip filename is too long" });
    assert.deepEqual(reservations, outcome === "success" ? [255, 8] : [255]);
    assert.equal(live, 0);
    assert.equal(closed, 1);
  });
}
