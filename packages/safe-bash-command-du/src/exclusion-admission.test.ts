import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Budget } from "./budget.js";
import { run, seed, trace, wrapped } from "./test-helpers.js";

for (const maxArgumentBytes of [1000, undefined]) {
  test(`exclusion admission stops reads and decoding before materializing the file (${maxArgumentBytes})`, async t => {
    const base = createMemoryFuseFileSystem(); await seed(base);
    await writeFuseFile(base, "/patterns", new TextEncoder().encode("abc\n".repeat(32)));
    let read = 0, released = 0;
    const checked = trace(wrapped(base, {
      async read(...args) { const bytes = await base.read(...args); read += bytes.length; return bytes; },
      async release(...args) { released++; await base.release(...args); },
    }));
    const decoded: number[] = [], admitted: string[] = [];
    const decode = TextDecoder.prototype.decode, text = Budget.prototype.text;
    t.mock.method(TextDecoder.prototype, "decode", function (this: TextDecoder, ...args: Parameters<TextDecoder["decode"]>) {
      decoded.push(args[0]?.byteLength ?? 0);
      return decode.apply(this, args);
    });
    t.mock.method(Budget.prototype, "text", function (this: Budget, value: string | Uint8Array) {
      text.call(this, value);
      admitted.push(typeof value === "string" ? value : Buffer.from(value).toString());
    });
    const result = await run(["-bcXpatterns", "tree"], { limits: {
      maxMetadataBytes: 25, maxPathBytes: 100,
      ...(maxArgumentBytes === undefined ? {} : { maxArgumentBytes }),
    } }, { fs: checked.fs });
    assert.equal(result.exitCode, 1); assert.equal(result.stdout, "");
    assert.match(result.stderr, /metadata limit/u);
    assert.ok(read > 0 && read <= 26, `read ${read} bytes`);
    assert.ok(Math.max(...decoded) <= 13, `decoded ${Math.max(...decoded)} bytes at once`);
    assert.ok(admitted.includes("abc"));
    assert.ok(admitted.reduce((size, value) => size + Buffer.byteLength(value), 0) <= 25);
    assert.equal(released, 1);
    assert.ok(!checked.calls.some(call => call.path.startsWith("/tree")));
  });
}

test("stdin exclusion admission stops within one large supplied chunk and closes the source", async t => {
  const decoded: number[] = [];
  const decode = TextDecoder.prototype.decode;
  t.mock.method(TextDecoder.prototype, "decode", function (this: TextDecoder, ...args: Parameters<TextDecoder["decode"]>) {
    decoded.push(args[0]?.byteLength ?? 0); return decode.apply(this, args);
  });
  let closed = false, pulls = 0;
  const stdin = { async *[Symbol.asyncIterator]() {
    try { pulls++; yield new TextEncoder().encode("abc\n".repeat(32)); pulls++; }
    finally { closed = true; }
  } };
  const checked = trace(createMemoryFuseFileSystem());
  const result = await run(["-bcX-", "tree"], { limits: { maxMetadataBytes: 25 } }, { stdin, fs: checked.fs });
  assert.equal(result.exitCode, 1); assert.equal(result.stdout, "");
  assert.match(result.stderr, /metadata limit/u);
  assert.ok(Math.max(...decoded) < 128);
  assert.equal(pulls, 1); assert.equal(closed, true); assert.equal(checked.calls.length, 0);
});

test("streamed exclusions preserve empty lines, final newlines, BOM and split UTF-8", async () => {
  const base = createMemoryFuseFileSystem();
  await writeFuseFile(base, "/é", new Uint8Array(3));
  await writeFuseFile(base, "/keep", new Uint8Array(5));
  for (const input of ["", "\n", "\n\n", "é", "é\n", "\né\n\n", "\ufeffé\n"]) {
    const bytes = new TextEncoder().encode(input);
    await writeFuseFile(base, "/patterns", bytes);
    for (const source of ["patterns", "-"]) {
      const fs = wrapped(base, { async read(ino, fh, offset, size, options) {
        return base.read(ino, fh, offset, Math.min(size, 1), options);
      } });
      const stdin = { async *[Symbol.asyncIterator]() { for (const byte of bytes) yield Uint8Array.of(byte); } };
      const result = await run(["-bc", "-X", source, "é", "keep"], {}, { fs, stdin });
      assert.deepEqual(result, { exitCode: 0, stdout: input.includes("é") ? "5\tkeep\n5\ttotal\n" : "3\té\n5\tkeep\n8\ttotal\n", stderr: "" });
    }
  }
});

test("exclusion limits bound long patterns and empty lines before walking", async () => {
  for (const [limits, input, diagnostic] of [
    [{ maxPathBytes: 10 }, "a".repeat(128), "path/name"],
    [{ maxArgumentBytes: 32 }, "a\n".repeat(32), "exclusion file bytes"],
    [{ maxSteps: 100 }, "\n".repeat(128), "work"],
    [{ maxMetadataBytes: 25 }, "é".repeat(64), "metadata"],
    [{ maxMetadataBytes: 25 }, new Uint8Array(128).fill(255), "metadata"],
  ] as const) {
    const checked = trace(createMemoryFuseFileSystem());
    let closed = false;
    const stdin = { async *[Symbol.asyncIterator]() {
      try { yield typeof input === "string" ? new TextEncoder().encode(input) : input; }
      finally { closed = true; }
    } };
    const result = await run(["-bcX-", "tree"], { limits }, { fs: checked.fs, stdin });
    assert.equal(result.exitCode, 1); assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(diagnostic), result.stderr);
    assert.equal(checked.calls.length, 0); assert.equal(closed, true);
  }
});

test("abort during an exclusion read releases the file without walking", async () => {
  const base = createMemoryFuseFileSystem();
  await writeFuseFile(base, "/patterns", new TextEncoder().encode("abc\n".repeat(32)));
  const controller = new AbortController(), reason = new Error("stop exclusion read");
  let released = 0;
  const checked = trace(wrapped(base, {
    async read(...args) { const bytes = await base.read(...args); controller.abort(reason); return bytes; },
    async release(...args) { released++; await base.release(...args); },
  }));
  await assert.rejects(run(["-bcXpatterns", "tree"], {}, { fs: checked.fs, signal: controller.signal }), error => error === reason);
  assert.equal(released, 1);
  assert.ok(!checked.calls.some(call => call.path.startsWith("/tree")));
});

test("the exclusion byte ceiling applies separately to each file", async () => {
  const fs = createMemoryFuseFileSystem(); await seed(fs);
  for (const name of ["one", "two"]) await writeFuseFile(fs, `/${name}`, new TextEncoder().encode("no\n".repeat(10)));
  assert.deepEqual(await run(["-bcXone", "-Xtwo", "tree/a"], { limits: { maxArgumentBytes: 32 } }, { fs }),
    { exitCode: 0, stdout: "3\ttree/a\n3\ttotal\n", stderr: "" });
  await writeFuseFile(fs, "/two", new TextEncoder().encode("no\n".repeat(11)));
  const result = await run(["-bcXone", "-Xtwo", "tree/a"], { limits: { maxArgumentBytes: 32 } }, { fs });
  assert.equal(result.exitCode, 1); assert.equal(result.stdout, "");
  assert.match(result.stderr, /exclusion file bytes limit/u);
});

test("abort closes an exclusion stdin reader whose next pull is pending", async () => {
  const controller = new AbortController(), reason = new Error("stop pending exclusion input");
  let entered!: () => void, closed = false;
  const reading = new Promise<void>(resolve => { entered = resolve; });
  const stdin = { [Symbol.asyncIterator]() { return {
    next(): Promise<IteratorResult<Uint8Array>> { entered(); return new Promise(() => {}); },
    async return(): Promise<IteratorResult<Uint8Array>> { closed = true; return { done: true, value: undefined }; },
  }; } };
  const task = run(["-bcX-", "tree"], {}, { stdin, signal: controller.signal });
  await reading; controller.abort(reason);
  await assert.rejects(task, error => error === reason);
  assert.equal(closed, true);
});
